// Dork — application controller.
import { pdfjsLib } from "./pdfjs.js";
import { DocTab } from "./doc-tab.js";
import { EditMode } from "./edit-mode.js";
import { flattenObjects } from "./pdf-edit.js";
import * as platform from "./platform.js";
import {
  settings, persist, resetSettings, ACCENTS, getRecent, addRecent, removeRecent,
} from "./settings.js";

const { AnnotationEditorType: AET, AnnotationEditorParamsType: AEP, AnnotationMode } = pdfjsLib;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const icon = (id) => `<svg class="icon"><use href="#${id}"/></svg>`;

const SWATCHES = {
  highlight: ["#ffd84d", "#7bea9e", "#7cd4ff", "#ffa8d5", "#ffb067", "#ff6b6b"],
  ink: ["#1d2127", "#e5484d", "#0090ff", "#30a46c", "#f76b15", "#6e56cf"],
  freetext: ["#1d2127", "#e5484d", "#0090ff", "#30a46c", "#6e56cf", "#ffffff"],
};
const TOOL_LABEL = { select: "Select", hand: "Hand", highlight: "Highlight", ink: "Draw", freetext: "Text", stamp: "Image" };

class App {
  tabs = [];
  active = null;
  readingMode = "normal";

  init() {
    this.readingMode = settings.reading;
    this.applyAppearance();
    this.bindToolbar();
    this.bindFind();
    this.bindSidebar();
    this.bindAnnotBar();
    this.bindSettings();
    this.bindKeyboard();
    this.bindDragDrop();
    this.bindPlatform();
    this.edit = new EditMode(this);
    this.renderRecent();
    this.updateUI();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.applyAppearance());
  }

  // ===================== Documents & tabs =====================
  async openFiles(files) {
    for (const file of files) {
      const existing = file.path && this.tabs.find((t) => t.path === file.path);
      if (existing) { this.activate(existing); continue; }
      const tab = new DocTab(this, file);
      this.tabs.push(tab);
      $("#viewerHost").prepend(tab.container);
      this.renderTabs();
      this.activate(tab);
      try {
        await tab.load(file.data);
        if (file.path) { addRecent(file.path, file.name); this.renderRecent(); }
        if (this.active === tab) { this.updateUI(); tab.container.focus(); }
      } catch (e) {
        await this.closeTab(tab, { force: true });
        if (!tab.cancelled) this.toast(`Could not open “${file.name}”: ${e.message || e}`, true);
      }
    }
  }

  async openDialog() {
    try { await this.openFiles(await platform.pickFiles()); }
    catch (e) { this.toast(`Could not open file: ${e.message}`, true); }
  }

  async openPaths(paths) {
    const files = [];
    for (const p of paths) {
      try { files.push(await platform.readPath(p)); }
      catch { removeRecent(p); this.renderRecent(); this.toast(`File not found: ${p}`, true); }
    }
    await this.openFiles(files);
  }

  activate(tab) {
    const prev = this.active;
    if (prev && prev !== tab) prev.container.hidden = true;
    this.active = tab;
    if (tab) {
      tab.container.hidden = false;
      tab.applyReadingMode();
      this.showSidebarPanel(tab.sidebarPanel);
      if (!$("#findbar").hidden && $("#findInput").value) this.runFind("");
    }
    this.edit?.onTabSwitch(prev);
    this.renderTabs();
    this.updateUI();
  }

  async closeTab(tab, { force = false } = {}) {
    if (!tab) return true;
    if (this.savingPromise) await this.savingPromise.catch(() => {}); // never close mid-save
    if (!force) await tab.commitDrafts?.(); // a stroke still being drawn counts as a change
    if (!force && tab.dirty) {
      this.activate(tab);
      const choice = await platform.askUnsaved(tab.name);
      if (choice === "cancel") return false;
      if (choice === "save" && !(await this.save(tab))) return false;
    }
    const idx = this.tabs.indexOf(tab);
    this.tabs.splice(idx, 1);
    await tab.destroy();
    if (this.active === tab) {
      this.active = null;
      this.activate(this.tabs[Math.min(idx, this.tabs.length - 1)] || null);
    } else {
      this.renderTabs();
    }
    return true;
  }

  cycleTab(dir) {
    if (this.tabs.length < 2) return;
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + dir + this.tabs.length) % this.tabs.length]);
  }

  renderTabs() {
    const host = $("#tabs");
    host.replaceChildren(...this.tabs.map((t) => {
      const el = document.createElement("div");
      el.className = "tab" + (t === this.active ? " active" : "") + (t.dirty ? " is-dirty" : "");
      el.setAttribute("role", "tab");
      el.title = t.path || t.name;
      el.innerHTML = `${icon("i-file")}<span class="name"></span><span class="dirty"></span><span class="close" title="Close (Ctrl+W)">${icon("i-x")}</span>`;
      el.querySelector(".name").textContent = t.name;
      el.addEventListener("mousedown", (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(t); } });
      el.addEventListener("click", (e) => {
        if (e.target.closest(".close")) this.closeTab(t); else this.activate(t);
      });
      return el;
    }));
    document.title = this.active ? `${this.active.dirty ? "• " : ""}${this.active.name} — Dork` : "Dork";
  }

  onTabEvent(tab, type, detail) {
    switch (type) {
      case "dirty": this.renderTabs(); break;
      case "page": this.updatePageUI(); break;
      case "scale": this.updateZoomUI(); break;
      case "tool":
        this.updateToolUI();
        // New tool: hand our saved colors/sizes to PDF.js as defaults (never repaint a selected annotation).
        if (settings.annot[tab.tool] && !tab.uiManager?.hasSelection) this.pushAnnotParams(tab.tool);
        break;
      case "loaded": this.updateUI(); this.showSidebarPanel(tab.sidebarPanel); break;
      case "findcount": this.updateFindCount(detail); break;
      case "findstate":
        $("#findbar").classList.toggle("notfound", detail.state === 1);
        if (detail.matchesCount) this.updateFindCount(detail.matchesCount);
        break;
    }
  }

  // ===================== Commands =====================
  run(cmd) {
    const t = this.active;
    const v = t?.pdfDoc ? t.viewer : null;
    switch (cmd) {
      case "open": return this.openDialog();
      case "save": return t && this.save(t);
      case "save-as": return t && this.save(t, true);
      case "print": return t && this.print(t);
      case "close-tab": return this.closeTab(t);
      case "properties": return t && this.showProperties(t);
      case "settings": return this.openSettings();
      case "shortcuts": return $("#dlgShortcuts").showModal();
      case "find": return t && this.openFind();
      case "toggle-sidebar": return t && this.toggleSidebar();
      case "reading-mode":
        this.readingMode = this.readingMode === "normal" ? (settings.reading !== "normal" ? settings.reading : "night") : "normal";
        this.tabs.forEach((x) => x.applyReadingMode());
        return this.updateUI();
      case "presentation": return t && this.presentation(t);
      case "edit-mode": return t && this.edit.toggle();
      case "app-close-request": return this.quit();
    }
    if (!v) return;
    switch (cmd) {
      case "prev-page": v.previousPage(); break;
      case "next-page": v.nextPage(); break;
      case "first-page": v.currentPageNumber = 1; break;
      case "last-page": v.currentPageNumber = v.pagesCount; break;
      case "zoom-in": v.increaseScale(); break;
      case "zoom-out": v.decreaseScale(); break;
      case "zoom-reset": v.currentScaleValue = "page-actual"; break;
      case "fit-width": v.currentScaleValue = "page-width"; break;
      case "fit-page": v.currentScaleValue = "page-fit"; break;
      case "rotate-cw": v.pagesRotation = (v.pagesRotation + 90) % 360; break;
      case "rotate-ccw": v.pagesRotation = (v.pagesRotation + 270) % 360; break;
      case "undo": t.uiManager?.undo(); break;
      case "redo": t.uiManager?.redo(); break;
      case "select-all": t.uiManager?.selectAll(); break;
    }
  }

  setTool(tool) {
    const t = this.active;
    if (!t?.pdfDoc) return;
    if (this.edit.active) this.edit.exit(); // annotation tools and edit mode don't mix
    t.setTool(tool);
    this.updateToolUI();
  }

  /** Save a tab. Concurrent calls share one save; closing waits for it (see closeTab). */
  save(tab, saveAs = false) {
    if (!tab?.pdfDoc) return Promise.resolve(false);
    if (this.savingPromise) return this.savingPromise;
    this.savingPromise = this.doSave(tab, saveAs).finally(() => { this.savingPromise = null; });
    return this.savingPromise;
  }

  async doSave(tab, saveAs) {
    this.toast(`Saving ${tab.name}…`);
    let data;
    const objects = tab.pendingEdits();
    try {
      this.edit.commitTyping();
      data = await tab.save(); // the bytes are built once and reused for retries / Save As
      // edit-mode changes (text edits, images, shapes, signatures) are written into the pages now
      if (objects.length) data = await flattenObjects(data, objects, await tab.pageInfo());
    } catch (e) {
      platform.log(`saveDocument failed for ${tab.path || tab.name}: ${e?.stack || e}`);
      this.toast(`Could not prepare “${tab.name}” for saving: ${e?.message || e}`, true);
      return false;
    }
    let result;
    for (;;) {
      try {
        result = await platform.saveBytes(data, { path: tab.path, name: tab.name, saveAs });
        break;
      } catch (e) {
        platform.log(`write failed for ${e.target || tab.path}: ${e.code} ${e.message}${e.holder ? ` (open in ${e.holder})` : ""}`);
        const locked = ["EBUSY", "EPERM", "EACCES", "UNKNOWN"].includes(e.code);
        const name = (e.target || tab.path || tab.name).split(/[\\/]/).pop();
        const choice = await platform.askLocked({ name, holder: e.holder, code: e.code, locked });
        if (choice === "retry") { this.toast(`Saving ${tab.name}…`); continue; }
        if (choice === "saveas") { saveAs = true; continue; }
        this.toast(`“${tab.name}” was not saved — your changes are still open here.`, true);
        return false;
      }
    }
    if (!result) { this.toast("Save cancelled — your changes are still open here."); return false; }
    if (typeof result === "string") {
      tab.path = result;
      tab.name = result.split(/[\\/]/).pop();
      addRecent(tab.path, tab.name);
      this.renderRecent();
    }
    if (objects.length) {
      // show the file exactly as saved, with the edits now part of the pages
      this.edit.afterSave(tab);
      await tab.reload(data, { markDirty: false });
      this.edit.renderAll(tab);
    } else {
      tab.pdfDoc.annotationStorage.resetModified();
    }
    tab.bytesDirty = false;
    tab.edit.undo = [];
    tab.edit.redo = [];
    tab.refreshDirty();
    this.renderTabs();
    this.updateUI();
    this.toast(`Saved ${tab.name}`);
    return true;
  }

  async quit() {
    for (const t of [...this.tabs]) {
      await t.commitDrafts?.();
      if (t.dirty && !(await this.closeTab(t))) return;
    }
    this.tabs.forEach((t) => t.remember());
    platform.confirmClose();
  }

  // ===================== Printing =====================
  async print(tab) {
    const pdf = tab.pdfDoc;
    const host = $("#printContainer");
    const urls = [];
    this.toast("Preparing pages for printing…");
    try {
      const imgs = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale: 150 / 72, rotation: (page.rotate + tab.viewer.pagesRotation) % 360 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({
          canvasContext: ctx, viewport, intent: "print",
          annotationMode: AnnotationMode.ENABLE_STORAGE, printAnnotationStorage: pdf.annotationStorage.print,
        }).promise;
        const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const img = new Image();
        img.src = url;
        imgs.push(img);
        canvas.width = canvas.height = 0;
      }
      host.replaceChildren(...imgs);
      await Promise.all(imgs.map((im) => im.decode().catch(() => {})));
      window.print();
    } catch (e) {
      this.toast(`Print failed: ${e.message}`, true);
    } finally {
      host.replaceChildren();
      urls.forEach((u) => URL.revokeObjectURL(u));
    }
  }

  // ===================== Presentation =====================
  async presentation(tab) {
    const v = tab.viewer;
    const saved = { scroll: v.scrollMode, spread: v.spreadMode, scale: v.currentScaleValue, page: v.currentPageNumber };
    try { await tab.container.requestFullscreen(); } catch { return; }
    this.presenting = tab;
    v.scrollMode = 3; v.spreadMode = 0;
    setTimeout(() => { v.currentScaleValue = "page-fit"; v.currentPageNumber = saved.page; }, 150);
    const onClick = (e) => { if (e.button === 0) v.nextPage(); };
    const onCtx = (e) => { e.preventDefault(); v.previousPage(); };
    tab.container.addEventListener("click", onClick);
    tab.container.addEventListener("contextmenu", onCtx);
    const onExit = () => {
      if (document.fullscreenElement) return;
      document.removeEventListener("fullscreenchange", onExit);
      tab.container.removeEventListener("click", onClick);
      tab.container.removeEventListener("contextmenu", onCtx);
      this.presenting = null;
      const page = v.currentPageNumber;
      v.scrollMode = saved.scroll; v.spreadMode = saved.spread;
      setTimeout(() => { v.currentScaleValue = saved.scale; v.currentPageNumber = page; }, 100);
    };
    document.addEventListener("fullscreenchange", onExit);
  }

  // ===================== Properties =====================
  async showProperties(tab) {
    const pdf = tab.pdfDoc;
    if (!pdf) return;
    const { info, metadata } = await pdf.getMetadata().catch(() => ({ info: {} }));
    const page = await pdf.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const date = (s) => { const d = s && pdfjsLib.PDFDateString.toDateObject(s); return d ? d.toLocaleString() : "—"; };
    const mm = (pt) => Math.round(pt * 25.4 / 72);
    const inch = (pt) => (pt / 72).toFixed(2);
    const sizeName = paperName(mm(vp.width), mm(vp.height));
    const rows = [
      ["File name", tab.name],
      ["Location", tab.path || "—"],
      ["File size", fmtBytes(tab.size)],
      ["Title", metadata?.get("dc:title") || info.Title || "—"],
      ["Author", info.Author || "—"],
      ["Subject", info.Subject || "—"],
      ["Keywords", info.Keywords || "—"],
      ["Created", date(info.CreationDate)],
      ["Modified", date(info.ModDate)],
      ["Application", info.Creator || "—"],
      ["PDF producer", info.Producer || "—"],
      ["PDF version", info.PDFFormatVersion || "—"],
      ["Pages", String(pdf.numPages)],
      ["Page size", `${mm(vp.width)} × ${mm(vp.height)} mm (${inch(vp.width)} × ${inch(vp.height)} in)${sizeName ? ` · ${sizeName}` : ""}`],
      ["Fast web view", info.IsLinearized ? "Yes" : "No"],
      ["Encrypted", info.EncryptFilterName ? `Yes (${info.EncryptFilterName})` : "No"],
      ["Forms", info.IsAcroFormPresent ? "AcroForm" : info.IsXFAPresent ? "XFA" : "None"],
    ];
    const dl = $("#propsList");
    dl.replaceChildren();
    for (const [k, val] of rows) {
      dl.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: val }));
    }
    $("#dlgProps").showModal();
  }

  // ===================== Password =====================
  askPassword(name, wrong) {
    const dlg = $("#dlgPassword");
    $("#pwMsg").textContent = wrong ? `Incorrect password. Try again for “${name}”.` : `“${name}” is protected. Enter its password to open it.`;
    $("#pwInput").value = "";
    return new Promise((resolve) => {
      dlg.onclose = () => resolve(dlg.returnValue === "ok" ? $("#pwInput").value : null);
      dlg.returnValue = "";
      dlg.showModal();
      $("#pwInput").focus();
    });
  }

  // ===================== Find =====================
  bindFind() {
    const input = $("#findInput");
    input.addEventListener("input", () => this.runFind(""));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); this.runFind("again", e.shiftKey); }
      if (e.key === "Escape") { e.preventDefault(); this.closeFind(); }
    });
    $("#findNext").onclick = () => this.runFind("again", false);
    $("#findPrev").onclick = () => this.runFind("again", true);
    $("#findCase").onchange = () => this.runFind("casesensitivitychange");
    $("#findWord").onchange = () => this.runFind("entirewordchange");
    $("#findAll").onchange = () => this.runFind("highlightallchange");
    $("#findClose").onclick = () => this.closeFind();
  }
  openFind() {
    const bar = $("#findbar");
    bar.hidden = false;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length < 120 && !sel.includes("\n")) { $("#findInput").value = sel; this.runFind(""); }
    $("#findInput").focus();
    $("#findInput").select();
  }
  closeFind() {
    $("#findbar").hidden = true;
    $("#findCount").textContent = "";
    this.active?.closeFind();
    this.active?.container.focus();
  }
  runFind(type, findPrevious = false) {
    const t = this.active;
    if (!t?.pdfDoc) return;
    const query = $("#findInput").value;
    if (!query) { $("#findCount").textContent = ""; $("#findbar").classList.remove("notfound"); t.closeFind(); return; }
    t.find(query, {
      caseSensitive: $("#findCase").checked, entireWord: $("#findWord").checked,
      highlightAll: $("#findAll").checked, findPrevious,
    }, type);
  }
  updateFindCount({ current, total }) {
    $("#findCount").textContent = total ? `${current || 0} of ${total}` : $("#findInput").value ? "No results" : "";
  }

  // ===================== Sidebar =====================
  bindSidebar() {
    for (const b of $$(".sidebar-tabs [data-panel]")) {
      b.addEventListener("click", () => this.showSidebarPanel(b.dataset.panel));
    }
    $("#sidebar").hidden = !settings.sidebar;
    document.documentElement.style.setProperty("--sidebar-w", `${settings.sidebarWidth}px`);
    const resizer = $("#sidebarResizer");
    resizer.addEventListener("pointerdown", (e) => {
      resizer.setPointerCapture(e.pointerId);
      const startX = e.clientX, startW = $("#sidebar").offsetWidth;
      const move = (ev) => {
        const w = Math.max(140, Math.min(480, startW + ev.clientX - startX));
        document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
      };
      const up = () => {
        resizer.removeEventListener("pointermove", move);
        settings.sidebarWidth = $("#sidebar").offsetWidth;
      };
      resizer.addEventListener("pointermove", move);
      resizer.addEventListener("pointerup", up, { once: true });
    });
  }
  showSidebarPanel(name) {
    const t = this.active;
    if (t) t.sidebarPanel = name;
    for (const b of $$(".sidebar-tabs [data-panel]")) b.classList.toggle("active", b.dataset.panel === name);
    for (const p of ["thumbs", "outline", "comments"]) $(`#panel-${p}`).hidden = p !== name;
    if (!t?.pdfDoc) { for (const p of ["thumbs", "outline", "comments"]) $(`#panel-${p}`).replaceChildren(); return; }
    if (name === "thumbs") t.thumbs?.attach($("#panel-thumbs"));
    if (name === "outline") $("#panel-outline").replaceChildren(t.outlineEl);
    if (name === "comments") t.showComments($("#panel-comments"));
  }
  toggleSidebar() {
    const sb = $("#sidebar");
    sb.hidden = !sb.hidden;
    if (!sb.hidden) this.showSidebarPanel(this.active?.sidebarPanel || "thumbs");
    this.updateUI();
  }

  // ===================== Annotation options bar =====================
  bindAnnotBar() {
    $("#annotColor").addEventListener("input", (e) => this.setAnnotParam("color", e.target.value));
    $("#annotSize").addEventListener("input", (e) => this.setAnnotParam("size", +e.target.value));
    $("#annotOpacity").addEventListener("input", (e) => this.setAnnotParam("opacity", +e.target.value));
  }
  setAnnotParam(key, value) {
    const tool = this.active?.tool;
    const conf = settings.annot[tool];
    if (!conf) return;
    conf[key] = value;
    persist("annot");
    this.pushAnnotParams(tool, key);
    this.renderAnnotBar();
  }
  /** Send the current option values for a tool to PDF.js (to the selected annotation, or as new defaults). */
  pushAnnotParams(tool, only) {
    const t = this.active;
    const c = settings.annot[tool];
    if (!t || !c) return;
    const send = (key, type, value) => { if (!only || only === key) t.updateParam(type, value); };
    if (tool === "highlight") {
      send("color", AEP.HIGHLIGHT_COLOR, c.color);
      send("size", AEP.HIGHLIGHT_THICKNESS, c.size);
    } else if (tool === "ink") {
      send("color", AEP.INK_COLOR, c.color);
      send("size", AEP.INK_THICKNESS, c.size);
      send("opacity", AEP.INK_OPACITY, c.opacity / 100);
    } else if (tool === "freetext") {
      send("color", AEP.FREETEXT_COLOR, c.color);
      send("size", AEP.FREETEXT_SIZE, c.size);
    }
  }
  renderAnnotBar() {
    const tool = this.active?.pdfDoc ? this.active.tool : null;
    const bar = $("#annotbar");
    const conf = settings.annot[tool];
    bar.hidden = !(conf || tool === "stamp") || !!this.edit?.active;
    if (bar.hidden) return;
    $("#annotLabel").textContent = TOOL_LABEL[tool];
    const hints = {
      highlight: "Drag across text to highlight it. Hold Shift to draw freely.",
      ink: "Draw on the page. Each stroke can be selected, moved and deleted.",
      freetext: "Click on the page to place a text box.",
      stamp: "Pick an image, then drag to place and resize it.",
    };
    $("#annotHint").textContent = hints[tool];
    for (const id of ["#swatches", ".color-custom", "#sizeWrap", "#opacityWrap"]) $(id).hidden = tool === "stamp";
    if (tool === "stamp") return;
    $("#swatches").replaceChildren(...SWATCHES[tool].map((c) => {
      const b = document.createElement("button");
      b.className = "swatch" + (c.toLowerCase() === conf.color.toLowerCase() ? " active" : "");
      b.style.background = c;
      b.title = c;
      b.onclick = () => this.setAnnotParam("color", c);
      return b;
    }));
    $("#annotColor").value = conf.color;
    const size = $("#annotSize");
    if (tool === "freetext") { size.min = 6; size.max = 72; $("#sizeLabel").textContent = "Font size"; }
    else if (tool === "highlight") { size.min = 4; size.max = 24; $("#sizeLabel").textContent = "Freehand width"; }
    else { size.min = 1; size.max = 20; $("#sizeLabel").textContent = "Thickness"; }
    size.value = conf.size;
    $("#sizeOut").textContent = conf.size;
    $("#opacityWrap").hidden = tool !== "ink";
    if (tool === "ink") { $("#annotOpacity").value = conf.opacity; $("#opacityOut").textContent = `${conf.opacity}%`; }
  }

  // ===================== Toolbar binding & state =====================
  bindToolbar() {
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cmd]");
      if (btn && !btn.disabled) this.run(btn.dataset.cmd);
      const tool = e.target.closest("[data-tool]");
      if (tool && !tool.disabled) this.setTool(tool.dataset.tool);
    });
    $("#btnNewTab").onclick = () => this.openDialog();
    const pageInput = $("#pageInput");
    pageInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { this.gotoPageInput(); this.active?.container.focus(); }
      if (e.key === "Escape") { this.updatePageUI(); this.active?.container.focus(); }
    });
    pageInput.addEventListener("change", () => this.gotoPageInput());
    pageInput.addEventListener("focus", () => pageInput.select());
    $("#zoomSelect").addEventListener("change", (e) => {
      const v = this.active?.viewer;
      const val = e.target.value;
      if (!v || val === "custom") return;
      if (isNaN(+val)) v.currentScaleValue = val; else v.currentScale = +val;
      this.active.container.focus();
    });
  }
  gotoPageInput() {
    const v = this.active?.viewer;
    if (!v?.pagesCount) return;
    const raw = $("#pageInput").value.trim();
    let n = parseInt(raw, 10);
    if (isNaN(n)) {
      // Allow page labels such as "iv"
      const idx = v._pageLabels?.indexOf(raw);
      n = idx >= 0 ? idx + 1 : v.currentPageNumber;
    }
    v.currentPageNumber = Math.max(1, Math.min(v.pagesCount, n));
    this.updatePageUI();
  }

  updateUI() {
    const hasDoc = !!this.active?.pdfDoc;
    for (const el of $$("[data-needs-doc]")) el.disabled = !hasDoc;
    $("#welcome").hidden = this.tabs.length > 0;
    $("#sidebar").classList.toggle("no-doc", !hasDoc);
    $("#btnSidebar").classList.toggle("active", !$("#sidebar").hidden);
    $("#btnReading").classList.toggle("active", this.readingMode !== "normal");
    $("#btnEdit").classList.toggle("active", !!this.edit?.active);
    this.edit?.renderProps();
    if (!hasDoc && !$("#findbar").hidden) $("#findbar").hidden = true;
    const t = this.active;
    $("#statusFile").textContent = t ? `${t.path || t.name} · ${fmtBytes(t.size)}` : "";
    this.updatePageUI();
    this.updateZoomUI();
    this.updateToolUI();
  }
  updatePageUI() {
    const v = this.active?.pdfDoc ? this.active.viewer : null;
    const n = v?.pagesCount || 0;
    const cur = n ? v.currentPageNumber : 0;
    if (document.activeElement !== $("#pageInput")) $("#pageInput").value = n ? (v.currentPageLabel || cur) : "";
    $("#pageCount").textContent = `/ ${n}`;
    $("#statusPage").textContent = n ? `Page ${cur} of ${n}${v.pagesRotation ? ` · ${v.pagesRotation}°` : ""}` : "";
  }
  updateZoomUI() {
    const v = this.active?.pdfDoc ? this.active.viewer : null;
    const sel = $("#zoomSelect");
    const custom = $("#zoomCustom");
    if (!v || !v.pagesCount) { $("#statusZoom").textContent = ""; return; }
    const pct = `${Math.round(v.currentScale * 100)}%`;
    $("#statusZoom").textContent = pct;
    const preset = String(v.currentScaleValue);
    const match = [...sel.options].find((o) => o.value === preset && !o.disabled && o !== custom);
    if (match) { sel.value = preset; custom.hidden = true; }
    else { custom.textContent = pct; custom.hidden = false; sel.value = "custom"; }
  }
  updateToolUI() {
    const tool = this.active?.pdfDoc ? this.active.tool : "select";
    for (const b of $$("[data-tool]")) b.classList.toggle("active", b.dataset.tool === tool);
    $("#statusTool").textContent = this.active?.pdfDoc ? TOOL_LABEL[tool] : "";
    this.renderAnnotBar();
  }

  // ===================== Settings & appearance =====================
  applyAppearance() {
    const theme = settings.theme === "system"
      ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : settings.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.setProperty("--accent", settings.accent);
    document.documentElement.style.setProperty("--accent-ink", contrastInk(settings.accent));
  }
  bindSettings() {
    const bindSel = (id, key, after) => {
      const el = $(id);
      el.addEventListener("change", () => {
        settings[key] = el.type === "checkbox" ? el.checked : el.value;
        after?.();
      });
    };
    bindSel("#setTheme", "theme", () => this.applyAppearance());
    bindSel("#setReading", "reading", () => { this.readingMode = settings.reading; this.tabs.forEach((t) => t.applyReadingMode()); this.updateUI(); });
    bindSel("#setZoom", "zoom");
    bindSel("#setScroll", "scroll", () => this.tabs.forEach((t) => t.pdfDoc && (t.viewer.scrollMode = +settings.scroll)));
    bindSel("#setSpread", "spread", () => this.tabs.forEach((t) => t.pdfDoc && (t.viewer.spreadMode = +settings.spread)));
    bindSel("#setSidebar", "sidebar");
    bindSel("#setRemember", "remember");
    $("#setHighlight").addEventListener("input", (e) => {
      settings.annot.highlight.color = e.target.value;
      persist("annot");
      if (this.active?.tool === "highlight") this.updateToolUI();
    });
    $("#accentRow").replaceChildren(...ACCENTS.map((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.style.background = c;
      b.title = c;
      b.onclick = () => { settings.accent = c; this.applyAppearance(); this.fillSettings(); };
      return b;
    }));
    $("#btnResetSettings").addEventListener("click", (e) => {
      e.preventDefault();
      resetSettings();
      this.readingMode = settings.reading;
      this.applyAppearance();
      this.tabs.forEach((t) => t.applyReadingMode());
      this.fillSettings();
      this.updateUI();
    });
  }
  openSettings() {
    this.fillSettings();
    $("#dlgSettings").showModal();
  }
  fillSettings() {
    $("#setTheme").value = settings.theme;
    $("#setReading").value = settings.reading;
    $("#setZoom").value = settings.zoom;
    $("#setScroll").value = String(settings.scroll);
    $("#setSpread").value = String(settings.spread);
    $("#setSidebar").checked = settings.sidebar;
    $("#setRemember").checked = settings.remember;
    $("#setHighlight").value = settings.annot.highlight.color;
    for (const b of $$("#accentRow button")) b.classList.toggle("active", b.title === settings.accent);
  }

  // ===================== Keyboard =====================
  bindKeyboard() {
    window.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const target = e.target;
      const editable = target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if ($$("dialog[open]").length) return;
      if (this.edit?.handleKey(e)) return;
      const t = this.active;
      const editing = t?.pdfDoc && t.viewer.annotationEditorMode > AET.NONE;

      if (mod) {
        const map = {
          o: "open", p: "print", f: "find", w: "close-tab", d: "properties", ",": "settings",
          "=": "zoom-in", "+": "zoom-in", "-": "zoom-out", "0": "zoom-reset", "1": "fit-page", "2": "fit-width",
          "[": "rotate-ccw", "]": "rotate-cw",
        };
        let cmd = null;
        if (k === "s") cmd = e.shiftKey ? "save-as" : "save";
        else if (k === "tab") { e.preventDefault(); return this.cycleTab(e.shiftKey ? -1 : 1); }
        else if (!editable && !editing && k === "z") cmd = e.shiftKey ? "redo" : "undo";
        else if (!editable && !editing && k === "y") cmd = "redo";
        else if (map[k] && !e.shiftKey && !e.altKey) cmd = map[k];
        if (cmd) { e.preventDefault(); this.run(cmd); }
        return;
      }
      if (e.key === "F1") { e.preventDefault(); return this.run("shortcuts"); }
      if (e.key === "F4") { e.preventDefault(); return this.run("toggle-sidebar"); }
      if (e.key === "F5") { e.preventDefault(); return this.run("presentation"); }
      if (editable || !t?.pdfDoc) return;

      if (e.key === "Escape") {
        if (!$("#findbar").hidden) return this.closeFind();
        if (t.tool !== "select" && !t.uiManager?.hasSelection) return this.setTool("select");
        return;
      }
      if (this.presenting) {
        if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) { e.preventDefault(); return t.viewer.nextPage(); }
        if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); return t.viewer.previousPage(); }
      }
      if (editing && t.uiManager?.hasSelection) return; // let PDF.js move/delete selected annotations
      if (e.altKey) return;
      const tools = { v: "select", h: e.shiftKey ? "highlight" : "hand", d: "ink", t: "freetext", i: "stamp" };
      if (tools[k]) { e.preventDefault(); return this.setTool(tools[k]); }
      if (k === "e" && !e.shiftKey) { e.preventDefault(); return this.run("edit-mode"); }
      if (k === "n" && !e.shiftKey) return this.run("reading-mode");
      if (e.key === "Home") { e.preventDefault(); return this.run("first-page"); }
      if (e.key === "End") { e.preventDefault(); return this.run("last-page"); }
      const v = t.viewer;
      const noHScroll = t.container.scrollWidth <= t.container.clientWidth;
      if (v.scrollMode === 3 || noHScroll) {
        if (e.key === "ArrowRight") { e.preventDefault(); return v.nextPage(); }
        if (e.key === "ArrowLeft") { e.preventDefault(); return v.previousPage(); }
      }
      if (v.scrollMode === 3 && (e.key === "PageDown" || e.key === " ")) { e.preventDefault(); return v.nextPage(); }
      if (v.scrollMode === 3 && e.key === "PageUp") { e.preventDefault(); return v.previousPage(); }
    });
  }

  // ===================== Drag & drop =====================
  bindDragDrop() {
    const overlay = $("#dropOverlay");
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer?.types?.includes("Files");
    window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; overlay.hidden = false; } });
    window.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; overlay.hidden = true; } });
    window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.hidden = true;
      const files = [...e.dataTransfer.files].filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
      if (!files.length) return this.toast("Only PDF files can be opened.", true);
      this.openFiles(await Promise.all(files.map(platform.fromFile)));
    });
  }

  // ===================== Platform =====================
  bindPlatform() {
    platform.onOpenPaths((paths) => this.openPaths(paths));
    platform.onMenu((cmd) => this.run(cmd));
    window.addEventListener("beforeunload", (e) => {
      this.tabs.forEach((t) => t.remember());
      if (!platform.isDesktop && this.tabs.some((t) => t.dirty)) { e.preventDefault(); e.returnValue = ""; }
    });
  }

  renderRecent() {
    const list = platform.isDesktop ? getRecent() : [];
    $("#recentWrap").hidden = !list.length;
    $("#recentList").replaceChildren(...list.map((r) => {
      const li = document.createElement("li");
      li.innerHTML = `${icon("i-file")}<div class="r-text"><div class="r-name"></div><div class="r-path"></div></div>`;
      li.querySelector(".r-name").textContent = r.name;
      li.querySelector(".r-path").textContent = r.path;
      li.title = r.path;
      li.onclick = () => this.openPaths([r.path]);
      return li;
    }));
  }

  toast(msg, error = false) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.toggle("error", error);
    el.classList.add("show");
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove("show"), error ? 5000 : 2500);
  }
}

// ===================== Helpers =====================
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
function contrastInk(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? "#111" : "#fff";
}
function paperName(w, h) {
  const [a, b] = [Math.min(w, h), Math.max(w, h)];
  const sizes = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [216, 279], Legal: [216, 356], Tabloid: [279, 432] };
  for (const [name, [x, y]] of Object.entries(sizes)) if (Math.abs(a - x) <= 2 && Math.abs(b - y) <= 2) return name;
  return "";
}

const app = new App();
window.folioApp = app;
app.init();
