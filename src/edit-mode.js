// Edit mode ("Edit PDF"): edit existing text, add text / images / shapes / signatures,
// white-out, crop, and page-level tools. Objects live in an overlay until the file is saved;
// saving writes them into the page content (see pdf-edit.js).
import { pdfjsLib } from "./pdfjs.js";
import * as ops from "./pdf-edit.js";
import * as platform from "./platform.js";
import { Organizer } from "./organize.js";
import { SignaturePad } from "./signature.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const PREFS_KEY = "folio.edit.v1";
const FONTS = ["Arial", "Times New Roman", "Courier New", "Calibri", "Verdana", "Georgia"];
const BOX_TYPES = new Set(["rect", "ellipse", "whiteout", "image"]);
const TOOL_HINTS = {
  edittext: "Click any text in the PDF to change it. The new text replaces the old text when you save.",
  text: "Click where the new text should go, then type.",
  image: "Click on the page to place the image (or drag to size it).",
  signature: "Click on the page to place your signature.",
  rect: "Drag to draw a rectangle.",
  ellipse: "Drag to draw an ellipse.",
  line: "Drag to draw a line.",
  arrow: "Drag to draw an arrow.",
  whiteout: "Drag over anything to cover it with the page colour.",
  crop: "Drag the area to keep.",
};

const DEFAULT_PREFS = {
  text: { font: "Arial", size: 12, bold: false, italic: false, color: "#1d2127" },
  shape: { stroke: "#e5484d", fill: "", width: 2, opacity: 1 },
};

const clone = (x) => JSON.parse(JSON.stringify(x));
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
let nextId = 1;

/** Display-space ↔ user-space matrices for a PDF.js page (display = as shown, y up, points). */
function matrices(pdfPage) {
  const vp = pdfPage.getViewport({ scale: 1, rotation: pdfPage.rotate });
  const [a, b, c, d, e, f] = vp.transform;
  const D = [a, -b, c, -d, e, vp.height - f];
  const det = D[0] * D[3] - D[1] * D[2];
  const M = [D[3] / det, -D[1] / det, -D[2] / det, D[0] / det, (D[2] * D[5] - D[3] * D[4]) / det, (D[1] * D[4] - D[0] * D[5]) / det];
  return { D, M, width: vp.width, height: vp.height, vp };
}

/** Where the browser puts the first baseline inside a line box (line-height 1.2), as a fraction of the font size. */
const baselineCache = new Map();
function baselineRatio(font, bold, italic) {
  const key = `${font}|${bold}|${italic}`;
  if (baselineCache.has(key)) return baselineCache.get(key);
  const box = document.createElement("div");
  box.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;font:${italic ? "italic " : ""}${bold ? "700 " : "400 "}100px "${font}";line-height:${ops.LINE_HEIGHT};white-space:pre`;
  box.innerHTML = 'Hg<span style="display:inline-block;width:0;height:0;vertical-align:baseline"></span>';
  document.body.append(box);
  const r = box.querySelector("span").offsetTop / 100;
  box.remove();
  baselineCache.set(key, r);
  return r;
}

function familyFrom(name) {
  if (!name) return null;
  if (/calibri|carlito/i.test(name)) return "Calibri";
  if (/verdana/i.test(name)) return "Verdana";
  if (/georgia/i.test(name)) return "Georgia";
  if (/courier|mono|consol|cousine/i.test(name)) return "Courier New";
  if (/sans|arial|helvet|segoe|roboto|open ?sans|lato|inter|noto ?sans|dejavu ?sans|tahoma|trebuchet|aptos/i.test(name)) return "Arial";
  if (/times|roman|serif|cambria|garamond|minion|book|palat|tinos|libertin|cmr|computer ?modern/i.test(name)) return "Times New Roman";
  return null;
}

/** Closest of our fonts to the PDF's font: real font name first, then PDF.js's fallbacks. */
function guessFont(fontObj, style) {
  const name = (fontObj?.name || "").replace(/^[A-Z]{6}\+/, "");
  const family = familyFrom(name)
    ?? (fontObj?.isSerifFont ? "Times New Roman" : null)
    ?? familyFrom(fontObj?.fallbackName) ?? familyFrom(style?.fontFamily) ?? "Arial";
  return {
    font: family,
    bold: !!fontObj?.bold || !!fontObj?.black || /bold|black|heavy|semibold|demi/i.test(name),
    italic: !!fontObj?.italic || /italic|oblique/i.test(name),
  };
}

const toHex = (r, g, b) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

export class EditMode {
  active = false;
  tool = "edittext";
  selected = null;     // object id
  pendingImage = null; // { src, w, h } waiting to be placed
  busy = false;

  constructor(app) {
    this.app = app;
    try { this.prefs = { ...clone(DEFAULT_PREFS), ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") }; }
    catch { this.prefs = clone(DEFAULT_PREFS); }
    this.organizer = new Organizer(this);
    this.signature = new SignaturePad();
    this.bindUI();
  }

  get tab() { return this.app.active?.pdfDoc ? this.app.active : null; }
  savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs)); }

  // ===================== Entering / leaving =====================
  toggle() { this.active ? this.exit() : this.enter(); }

  enter() {
    const tab = this.tab;
    if (!tab) return;
    this.active = true;
    tab.setTool("select");
    this.savedRotation = tab.viewer.pagesRotation;
    if (tab.viewer.pagesRotation) tab.viewer.pagesRotation = 0; // edit in the page's own orientation
    this.hookTab(tab);
    tab.container.classList.add("editing");
    $("#editbar").hidden = false;
    this.setTool("edittext");
    this.renderAll(tab);
    this.app.updateUI();
  }

  exit() {
    const tab = this.app.active;
    this.commitTyping();
    this.select(null);
    this.active = false;
    this.pendingImage = null;
    if (tab) {
      tab.container.classList.remove("editing");
      tab.container.dataset.editTool = "";
      if (this.savedRotation) tab.viewer.pagesRotation = this.savedRotation;
    }
    $("#editbar").hidden = true;
    this.organizer.close();
    this.app.updateUI();
  }

  /** Called when the active tab changes. */
  onTabSwitch(prev) {
    if (prev && prev !== this.app.active) {
      prev.container.classList.remove("editing");
    }
    if (this.active) {
      if (!this.tab) return this.exit();
      this.hookTab(this.tab);
      this.tab.container.classList.add("editing");
      this.setTool(this.tool);
      this.renderAll(this.tab);
    }
  }

  setTool(tool) {
    const tab = this.tab;
    this.commitTyping();
    if (tool !== this.tool) this.pendingImage = null;
    this.tool = tool;
    for (const b of $$("[data-edit-tool]")) b.classList.toggle("active", b.dataset.editTool === tool);
    if (tab) tab.container.dataset.editTool = tool;
    $("#editHint").textContent = TOOL_HINTS[tool] || "";
    this.renderProps();
    if (tool === "image") this.pickImage();
    if (tool === "signature") this.pickSignature();
  }

  // ===================== Overlay layers =====================
  hookTab(tab) {
    if (tab._editHooked) return;
    tab._editHooked = true;
    tab.eventBus.on("pagerendered", ({ pageNumber }) => this.renderPage(tab, pageNumber));
    tab.eventBus.on("scalechanging", () => requestAnimationFrame(() => this.renderAll(tab)));
  }

  layerFor(tab, n) {
    const pv = tab.viewer.getPageView(n - 1);
    if (!pv?.div) return null;
    let layer = pv.div.querySelector(":scope > .edit-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "edit-layer";
      layer.dataset.page = n;
      pv.div.append(layer);
      this.bindLayer(tab, layer, n);
    }
    return layer;
  }

  info(tab, n) {
    tab._mats ||= new Map();
    const pv = tab.viewer.getPageView(n - 1);
    if (!tab._mats.has(n) && pv?.pdfPage) tab._mats.set(n, matrices(pv.pdfPage));
    return tab._mats.get(n);
  }

  /** display point → CSS px inside the page div */
  toPx(tab, n, x, y) {
    const pv = tab.viewer.getPageView(n - 1);
    const [ux, uy] = apply(this.info(tab, n).M, x, y);
    return pv.viewport.convertToViewportPoint(ux, uy);
  }

  /** pointer event → display point on page n */
  fromEvent(tab, n, e) {
    const pv = tab.viewer.getPageView(n - 1);
    const r = pv.div.getBoundingClientRect();
    const [ux, uy] = pv.viewport.convertToPdfPoint(e.clientX - r.left, e.clientY - r.top);
    return apply(this.info(tab, n).D, ux, uy);
  }

  scale(tab, n) { return tab.viewer.getPageView(n - 1).viewport.scale; }

  renderAll(tab = this.tab) {
    if (!tab?.pdfDoc) return;
    const pages = new Set(tab.edit.objects.map((o) => o.page));
    const editingHere = this.active && tab === this.tab;
    for (const pv of tab.viewer._pages || []) {
      if (pv.div?.querySelector(".edit-layer") || (editingHere && pv.pdfPage)) pages.add(pv.id);
    }
    for (const n of pages) this.renderPage(tab, n);
  }

  renderPage(tab, n) {
    if (!tab.pdfDoc || !tab.viewer.getPageView(n - 1)?.pdfPage) return;
    const objs = tab.edit.objects.filter((o) => o.page === n);
    if (!objs.length && !(this.active && tab === this.tab)) {
      tab.viewer.getPageView(n - 1).div.querySelector(":scope > .edit-layer")?.replaceChildren();
      return;
    }
    const layer = this.layerFor(tab, n);
    if (!layer) return;
    const keep = new Set(objs.map((o) => String(o.id)));
    for (const el of [...layer.querySelectorAll(":scope > .edit-obj")]) if (!keep.has(el.dataset.id)) el.remove();
    for (const o of objs) this.renderObject(tab, layer, o);
  }

  renderObject(tab, layer, o) {
    let el = layer.querySelector(`:scope > .edit-obj[data-id="${o.id}"]`);
    const fresh = !el;
    if (fresh) {
      el = document.createElement("div");
      el.className = `edit-obj type-${o.type}`;
      el.dataset.id = o.id;
      layer.append(el);
    }
    const n = o.page, s = this.scale(tab, n);
    el.classList.toggle("selected", this.selected === o.id && this.active);

    if (o.type === "text" || o.type === "textedit") {
      const [x, y] = this.toPx(tab, n, o.rect[0], o.rect[3]);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.width = el.style.height = "";
      let cover = el.querySelector(".cover");
      if (o.type === "textedit") {
        if (!cover) { cover = document.createElement("div"); cover.className = "cover"; el.prepend(cover); }
        const [cx1, cy1] = this.toPx(tab, n, o.cover[0], o.cover[3]);
        const [cx2, cy2] = this.toPx(tab, n, o.cover[2], o.cover[1]);
        Object.assign(cover.style, { left: `${cx1 - x}px`, top: `${cy1 - y}px`, width: `${cx2 - cx1}px`, height: `${cy2 - cy1}px`, background: o.coverColor });
      }
      let t = el.querySelector(".edit-text");
      if (!t) {
        t = document.createElement("div");
        t.className = "edit-text";
        t.spellcheck = false;
        el.append(t);
        t.addEventListener("input", () => {
          o.text = t.innerText.replace(/\n$/, "");
          this.measureText(tab, o, t);
          tab.refreshDirty();
        });
        t.addEventListener("blur", () => this.onTextBlur(tab, o, t));
        t.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); t.blur(); } e.stopPropagation(); });
        t.addEventListener("paste", (e) => { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain")); });
      }
      if (document.activeElement !== t && t.innerText !== o.text) t.innerText = o.text;
      Object.assign(t.style, {
        fontFamily: `"${o.font}"`, fontSize: `${o.size * s}px`, fontWeight: o.bold ? 700 : 400,
        fontStyle: o.italic ? "italic" : "normal", color: o.color, opacity: o.opacity ?? 1,
        minWidth: o.type === "textedit" ? `${(o.cover[2] - o.cover[0]) * s}px` : "4px",
      });
      if (fresh) requestAnimationFrame(() => this.measureText(tab, o, t));
      return;
    }

    if (o.type === "line" || o.type === "arrow") {
      const [ax, ay] = this.toPx(tab, n, o.pts[0], o.pts[1]);
      const [bx, by] = this.toPx(tab, n, o.pts[2], o.pts[3]);
      const pad = 8 + o.width * s * 2;
      const left = Math.min(ax, bx) - pad, top = Math.min(ay, by) - pad;
      Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${Math.abs(bx - ax) + pad * 2}px`, height: `${Math.abs(by - ay) + pad * 2}px` });
      const [p, q] = [[ax - left, ay - top], [bx - left, by - top]];
      const sw = o.width * s;
      let head = "";
      let [ex, ey] = q;
      if (o.type === "arrow") {
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        const h = Math.min(len * 0.6, Math.max(8 * s, o.width * 4 * s));
        const ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
        ex = q[0] - ux * h * 0.8; ey = q[1] - uy * h * 0.8;
        const l = [q[0] - ux * h - uy * h * 0.45, q[1] - uy * h + ux * h * 0.45];
        const r = [q[0] - ux * h + uy * h * 0.45, q[1] - uy * h - ux * h * 0.45];
        head = `<polygon points="${q[0]},${q[1]} ${l[0]},${l[1]} ${r[0]},${r[1]}" fill="${o.stroke}"/>`;
      }
      el.innerHTML = `<svg width="100%" height="100%" style="opacity:${o.opacity ?? 1}"><line x1="${p[0]}" y1="${p[1]}" x2="${ex}" y2="${ey}" stroke="${o.stroke}" stroke-width="${sw}" stroke-linecap="round"/>${head}</svg>` +
        (this.selected === o.id && this.active ? `<div class="handle" data-handle="p1" style="left:${p[0]}px;top:${p[1]}px"></div><div class="handle" data-handle="p2" style="left:${q[0]}px;top:${q[1]}px"></div>` : "");
      return;
    }

    // box types
    const [x1, y1] = this.toPx(tab, n, o.rect[0], o.rect[3]);
    const [x2, y2] = this.toPx(tab, n, o.rect[2], o.rect[1]);
    const L = Math.min(x1, x2), T = Math.min(y1, y2), W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
    Object.assign(el.style, { left: `${L}px`, top: `${T}px`, width: `${W}px`, height: `${H}px` });
    const sw = (o.width || 0) * s;
    let inner = "";
    if (o.type === "image") inner = `<img src="${o.src}" draggable="false" style="opacity:${o.opacity ?? 1}">`;
    else if (o.type === "whiteout") inner = `<div class="fill" style="background:${o.fill}"></div>`;
    else if (o.type === "rect") inner = `<svg width="100%" height="100%" style="opacity:${o.opacity ?? 1}"><rect x="${sw / 2}" y="${sw / 2}" width="${Math.max(0, W - sw)}" height="${Math.max(0, H - sw)}" fill="${o.fill || "none"}" stroke="${o.stroke || "none"}" stroke-width="${o.stroke ? sw : 0}"/></svg>`;
    else if (o.type === "ellipse") inner = `<svg width="100%" height="100%" style="opacity:${o.opacity ?? 1}"><ellipse cx="${W / 2}" cy="${H / 2}" rx="${Math.max(0, W / 2 - sw / 2)}" ry="${Math.max(0, H / 2 - sw / 2)}" fill="${o.fill || "none"}" stroke="${o.stroke || "none"}" stroke-width="${o.stroke ? sw : 0}"/></svg>`;
    const handles = this.selected === o.id && this.active ? ["nw", "ne", "sw", "se"].map((h) => `<div class="handle ${h}" data-handle="${h}"></div>`).join("") : "";
    el.innerHTML = inner + handles;
  }

  /** Keep a text object's box in sync with what was typed. */
  measureText(tab, o, t) {
    const s = this.scale(tab, o.page);
    const w = Math.max(t.offsetWidth / s, o.type === "textedit" ? o.cover[2] - o.cover[0] : 4);
    const h = t.offsetHeight / s;
    const wasInitial = o.initial && o.initial === ops.textState(o);
    o.rect = [o.rect[0], o.rect[3] - h, o.rect[0] + w, o.rect[3]];
    if (wasInitial) o.initial = ops.textState(o); // measuring alone is not a change
    this.renderProps();
  }

  onTextBlur(tab, o, t) {
    t.contentEditable = "false";
    if (o.type === "text" && !o.text.trim()) {
      tab.edit.objects = tab.edit.objects.filter((x) => x !== o);
      if (this.selected === o.id) this.selected = null;
      tab.refreshDirty();
      this.renderPage(tab, o.page);
    }
  }

  commitTyping() {
    const el = document.activeElement;
    if (el?.classList?.contains("edit-text")) el.blur();
  }

  // ===================== Pointer interaction =====================
  bindLayer(tab, layer, n) {
    layer.addEventListener("pointerdown", (e) => {
      if (!this.active || e.button !== 0 || tab !== this.tab) return;
      const objEl = e.target.closest(".edit-obj");
      if (objEl) return this.onObjectPointerDown(tab, n, objEl, e);
      this.onLayerPointerDown(tab, n, layer, e);
    });
    layer.addEventListener("pointermove", (e) => {
      if (!this.active || this.tool !== "edittext" || this.drag) return;
      this.hoverText(tab, n, layer, e);
    });
    layer.addEventListener("pointerleave", () => layer.querySelector(".text-hover")?.remove());
    // the default mousedown action would move focus to the page and end typing right away
    layer.addEventListener("mousedown", (e) => {
      if (this.active && !e.target.closest(".edit-text[contenteditable='plaintext-only']")) e.preventDefault();
    });
  }

  object(tab, id) { return tab.edit.objects.find((o) => o.id === id); }

  select(id) {
    const tab = this.app.active;
    const prev = this.selected;
    this.selected = id;
    if (tab) {
      for (const pid of [prev, id]) {
        const o = pid != null && this.object(tab, pid);
        if (o) this.renderPage(tab, o.page);
      }
    }
    this.renderProps();
  }

  onObjectPointerDown(tab, n, objEl, e) {
    const o = this.object(tab, +objEl.dataset.id);
    if (!o) return;
    const handle = e.target.dataset.handle;
    const textEl = objEl.querySelector(".edit-text");
    if (textEl && textEl.isContentEditable && !handle) return; // typing: let the caret move
    e.preventDefault();
    e.stopPropagation();
    if (this.selected !== o.id) this.select(o.id);
    const start = this.fromEvent(tab, n, e);
    const before = clone(o);
    let moved = false;
    const layer = objEl.parentElement;
    layer.setPointerCapture(e.pointerId);
    this.drag = true;
    const move = (ev) => {
      const p = this.fromEvent(tab, n, ev);
      const dx = p[0] - start[0], dy = p[1] - start[1];
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      moved = true;
      this.transform(o, before, handle, dx, dy, ev.shiftKey);
      this.renderObject(tab, layer, o);
    };
    const up = () => {
      layer.removeEventListener("pointermove", move);
      layer.removeEventListener("pointerup", up);
      layer.removeEventListener("pointercancel", up);
      this.drag = false;
      if (moved) this.pushUndo(tab, { objects: this.snapshotWith(tab, o, before) });
      else if (textEl) this.startTyping(textEl, e);
      this.renderObject(tab, layer, o);
    };
    layer.addEventListener("pointermove", move);
    layer.addEventListener("pointerup", up);
    layer.addEventListener("pointercancel", up);
  }

  /** Objects list as it was before `o` changed (for undo). */
  snapshotWith(tab, o, before) {
    return tab.edit.objects.map((x) => (x === o ? before : clone(x)));
  }

  transform(o, b, handle, dx, dy, shift) {
    if (o.type === "line" || o.type === "arrow") {
      const p = [...b.pts];
      if (handle === "p1") { p[0] += dx; p[1] += dy; }
      else if (handle === "p2") { p[2] += dx; p[3] += dy; }
      else { p[0] += dx; p[1] += dy; p[2] += dx; p[3] += dy; }
      o.pts = p;
      o.rect = [Math.min(p[0], p[2]), Math.min(p[1], p[3]), Math.max(p[0], p[2]), Math.max(p[1], p[3])];
      return;
    }
    let [x1, y1, x2, y2] = b.rect;
    if (!handle) {
      o.rect = [x1 + dx, y1 + dy, x2 + dx, y2 + dy];
      if (o.cover) o.cover = [b.cover[0] + dx, b.cover[1] + dy, b.cover[2] + dx, b.cover[3] + dy];
      return;
    }
    // corner resize (display space: y up, so "n" is the top = y2)
    if (handle.includes("w")) x1 = Math.min(x1 + dx, x2 - 4);
    if (handle.includes("e")) x2 = Math.max(x2 + dx, x1 + 4);
    if (handle.includes("n")) y2 = Math.max(y2 + dy, y1 + 4);
    if (handle.includes("s")) y1 = Math.min(y1 + dy, y2 - 4);
    if (o.type === "image" && !shift) { // keep the picture's proportions unless Shift is held
      const ratio = (b.rect[2] - b.rect[0]) / (b.rect[3] - b.rect[1]);
      const w = x2 - x1, h = w / ratio;
      if (handle.includes("n")) y2 = y1 + h; else y1 = y2 - h;
    }
    o.rect = [x1, y1, x2, y2];
  }

  startTyping(textEl, e) {
    textEl.contentEditable = "plaintext-only";
    textEl.focus({ preventScroll: true });
    const range = e && document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (range && textEl.contains(range.startContainer)) {
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  onLayerPointerDown(tab, n, layer, e) {
    e.preventDefault();
    this.commitTyping();
    const p = this.fromEvent(tab, n, e);
    const t = this.tool;
    if (t === "edittext") return this.editTextAt(tab, n, p, e);
    if (t === "text") return this.addText(tab, n, p);
    if ((t === "image" || t === "signature") && !this.pendingImage) {
      return t === "image" ? this.pickImage() : this.pickSignature();
    }
    this.select(null);
    // drag-to-create tools
    const draft = this.newObject(tab, t, n, p);
    if (!draft) return;
    layer.setPointerCapture(e.pointerId);
    this.drag = true;
    const moveFn = (ev) => {
      const q = this.fromEvent(tab, n, ev);
      this.shapeFromDrag(draft, p, q, ev.shiftKey);
      if (draft.type !== "crop") this.renderObject(tab, layer, draft);
      else this.renderCropBox(tab, layer, draft);
    };
    const upFn = (ev) => {
      layer.removeEventListener("pointermove", moveFn);
      layer.removeEventListener("pointerup", upFn);
      this.drag = false;
      const q = this.fromEvent(tab, n, ev);
      const tiny = Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5;
      if (draft.type === "crop") return tiny ? layer.querySelector(".crop-box")?.remove() : this.confirmCrop(tab, n, layer, draft);
      if (tiny) {
        if (draft.type === "image") this.shapeFromDrag(draft, p, [p[0] + draft.natural.w, p[1] - draft.natural.h], false, true);
        else if (BOX_TYPES.has(draft.type)) this.shapeFromDrag(draft, p, [p[0] + 120, p[1] - 70]);
        else this.shapeFromDrag(draft, p, [p[0] + 120, p[1]]);
      }
      this.pushUndo(tab, { objects: tab.edit.objects.filter((o) => o !== draft).map(clone) });
      if (draft.type === "image") { this.pendingImage = null; this.setTool("edittext"); }
      this.select(draft.id);
      this.renderPage(tab, n);
      tab.refreshDirty();
    };
    layer.addEventListener("pointermove", moveFn);
    layer.addEventListener("pointerup", upFn);
    if (draft.type !== "crop") { tab.edit.objects.push(draft); this.renderObject(tab, layer, draft); }
  }

  newObject(tab, t, n, p) {
    const sp = this.prefs.shape;
    const base = { id: nextId++, page: n, rect: [p[0], p[1], p[0], p[1]] };
    if (t === "rect" || t === "ellipse") return { ...base, type: t, stroke: sp.stroke, fill: sp.fill, width: sp.width, opacity: sp.opacity };
    if (t === "line" || t === "arrow") return { ...base, type: t, pts: [p[0], p[1], p[0], p[1]], stroke: sp.stroke, width: sp.width, opacity: sp.opacity };
    if (t === "whiteout") return { ...base, type: "whiteout", fill: this.sampleColors(tab, n, [p[0] - 3, p[1] - 3, p[0] + 3, p[1] + 3]).bg };
    if (t === "crop") return { ...base, type: "crop" };
    if ((t === "image" || t === "signature") && this.pendingImage) {
      const img = this.pendingImage;
      const maxW = t === "signature" ? 160 : 220;
      const w = Math.min(maxW, img.w * 0.75), h = (w * img.h) / img.w;
      return { ...base, type: "image", src: img.src, natural: { w, h }, opacity: 1 };
    }
    return null;
  }

  shapeFromDrag(o, p, q, shift, exact = false) {
    let [qx, qy] = q;
    if (o.type === "line" || o.type === "arrow") {
      if (shift) { // snap to 45°
        const a = Math.round(Math.atan2(qy - p[1], qx - p[0]) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(qx - p[0], qy - p[1]);
        qx = p[0] + Math.cos(a) * len; qy = p[1] + Math.sin(a) * len;
      }
      o.pts = [p[0], p[1], qx, qy];
      o.rect = [Math.min(p[0], qx), Math.min(p[1], qy), Math.max(p[0], qx), Math.max(p[1], qy)];
      return;
    }
    if (o.type === "image" && !exact && o.natural) { // keep proportions while dragging
      const w = Math.abs(qx - p[0]);
      const h = (w * o.natural.h) / o.natural.w;
      qy = p[1] + (qy < p[1] ? -h : h);
    } else if (shift) {
      const d = Math.max(Math.abs(qx - p[0]), Math.abs(qy - p[1]));
      qx = p[0] + Math.sign(qx - p[0] || 1) * d; qy = p[1] + Math.sign(qy - p[1] || 1) * d;
    }
    o.rect = [Math.min(p[0], qx), Math.min(p[1], qy), Math.max(p[0], qx), Math.max(p[1], qy)];
  }

  // ===================== Text =====================
  addText(tab, n, p) {
    const tp = this.prefs.text;
    const b = baselineRatio(tp.font, tp.bold, tp.italic);
    const o = {
      id: nextId++, type: "text", page: n, text: "", ...tp, baseline: b, opacity: 1,
      rect: [p[0], p[1] - tp.size * ops.LINE_HEIGHT, p[0] + 4, p[1]],
    };
    // put the first baseline where the user clicked
    o.rect = [p[0], p[1] + b * tp.size - tp.size * ops.LINE_HEIGHT, p[0] + 4, p[1] + b * tp.size];
    this.pushUndo(tab, { objects: tab.edit.objects.map(clone) });
    tab.edit.objects.push(o);
    this.selected = o.id;
    this.renderPage(tab, n);
    this.renderProps();
    const el = this.layerFor(tab, n).querySelector(`.edit-obj[data-id="${o.id}"] .edit-text`);
    this.startTyping(el);
  }

  /** Lines of text on a page, in display space (cached per tab and page). */
  async textLines(tab, n) {
    tab._lines ||= new Map();
    if (tab._lines.has(n)) return tab._lines.get(n);
    const promise = (async () => {
      const page = await tab.pdfDoc.getPage(n);
      const { vp, width, height } = matrices(page);
      const content = await page.getTextContent();
      const items = [];
      for (const it of content.items) {
        if (!it.str || !it.transform) continue;
        const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
        if (Math.abs(tx[1]) > 0.01 * Math.abs(tx[0]) || tx[0] <= 0) continue; // only horizontal, upright text
        const size = Math.hypot(tx[2], tx[3]);
        if (size < 1) continue;
        const style = content.styles[it.fontName] || {};
        items.push({
          str: it.str, x: tx[4], base: height - tx[5], w: it.width * (tx[0] / Math.hypot(it.transform[0], it.transform[1]) || 1),
          size, fontName: it.fontName, style, eol: it.hasEOL,
        });
      }
      // merge neighbouring runs on the same baseline into one editable line
      items.sort((a, b) => b.base - a.base || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const last = lines.at(-1);
        const sameLine = last && Math.abs(last.base - it.base) < it.size * 0.25 && Math.abs(last.size - it.size) < it.size * 0.3;
        const gap = last ? it.x - (last.x + last.w) : 0;
        if (sameLine && gap > -it.size * 0.3 && gap < it.size * 1.2 && !last.eol) {
          const needsSpace = gap > it.size * 0.18 && !last.str.endsWith(" ") && !it.str.startsWith(" ");
          last.str += (needsSpace ? " " : "") + it.str;
          last.w = Math.max(last.w, it.x + it.w - last.x);
          last.eol = it.eol;
        } else {
          lines.push({ ...it });
        }
      }
      for (const l of lines) {
        const asc = l.style.ascent || 0.9, desc = l.style.descent || -0.22;
        l.box = [l.x - 0.5, l.base + desc * l.size - 0.5, l.x + l.w + 0.5, l.base + asc * l.size + 0.5];
        l.str = l.str.replace(/\s+$/, "");
      }
      void width;
      return lines.filter((l) => l.str);
    })();
    tab._lines.set(n, promise);
    return promise;
  }

  lineAt(lines, p) {
    return lines.find((l) => p[0] >= l.box[0] - 2 && p[0] <= l.box[2] + 2 && p[1] >= l.box[1] - 1 && p[1] <= l.box[3] + 1);
  }

  async hoverText(tab, n, layer, e) {
    const p = this.fromEvent(tab, n, e);
    const lines = await this.textLines(tab, n);
    const l = this.lineAt(lines, p);
    let box = layer.querySelector(".text-hover");
    if (!l || l.taken) { box?.remove(); return; }
    if (!box) { box = document.createElement("div"); box.className = "text-hover"; layer.append(box); }
    const [x1, y1] = this.toPx(tab, n, l.box[0], l.box[3]);
    const [x2, y2] = this.toPx(tab, n, l.box[2], l.box[1]);
    Object.assign(box.style, { left: `${x1}px`, top: `${y1}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
  }

  async editTextAt(tab, n, p, e) {
    const lines = await this.textLines(tab, n);
    const l = this.lineAt(lines, p);
    if (!l) { this.select(null); return; }
    const existing = tab.edit.objects.find((o) => o.type === "textedit" && o.page === n && o.lineKey === `${l.x}|${l.base}`);
    if (existing) {
      this.select(existing.id);
      const el = this.layerFor(tab, n).querySelector(`.edit-obj[data-id="${existing.id}"] .edit-text`);
      return this.startTyping(el, e);
    }
    const page = await tab.pdfDoc.getPage(n);
    // the font object arrives with the page's rendering; wait for it briefly if needed
    const fontObj = await new Promise((resolve) => {
      try {
        if (page.commonObjs.has(l.fontName)) return resolve(page.commonObjs.get(l.fontName));
        page.commonObjs.get(l.fontName, resolve);
      } catch { return resolve(null); }
      setTimeout(() => resolve(null), 800);
    });
    const f = guessFont(fontObj, l.style);
    const colors = this.sampleColors(tab, n, l.box);
    const size = Math.round(l.size * 4) / 4;
    const b = baselineRatio(f.font, f.bold, f.italic);
    const o = {
      id: nextId++, type: "textedit", page: n, text: l.str, original: l.str, lineKey: `${l.x}|${l.base}`,
      ...f, size, color: colors.fg, baseline: b, opacity: 1,
      cover: l.box, coverColor: colors.bg,
      rect: [l.x, l.base + b * size - size * ops.LINE_HEIGHT, l.x + l.w, l.base + b * size],
    };
    o.initial = ops.textState(o);
    l.taken = true;
    this.layerFor(tab, n).querySelector(".text-hover")?.remove();
    this.pushUndo(tab, { objects: tab.edit.objects.map(clone) });
    tab.edit.objects.push(o);
    this.selected = o.id;
    this.renderPage(tab, n);
    this.renderProps();
    tab.refreshDirty();
    const el = this.layerFor(tab, n).querySelector(`.edit-obj[data-id="${o.id}"] .edit-text`);
    this.startTyping(el, e);
  }

  /** Background and text colours under a display-space box, read from the rendered page. */
  sampleColors(tab, n, box) {
    const fallback = { bg: "#ffffff", fg: "#000000" };
    try {
      const pv = tab.viewer.getPageView(n - 1);
      const canvas = pv.canvas;
      if (!canvas?.width) return fallback;
      const [x1, y1] = this.toPx(tab, n, box[0], box[3]);
      const [x2, y2] = this.toPx(tab, n, box[2], box[1]);
      const k = canvas.width / pv.div.clientWidth;
      const sx = Math.max(0, Math.floor(Math.min(x1, x2) * k)), sy = Math.max(0, Math.floor(Math.min(y1, y2) * k));
      const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(Math.abs(x2 - x1) * k)));
      const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(Math.abs(y2 - y1) * k)));
      const data = canvas.getContext("2d").getImageData(sx, sy, sw, sh).data;
      // background = most common colour (quantised); text = the colour furthest from it
      const counts = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | (data[i + 2] >> 3);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      let bgKey = 0, best = -1;
      for (const [key, c] of counts) if (c > best) { best = c; bgKey = key; }
      let br = 0, bg = 0, bb = 0, m = 0;
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | (data[i + 2] >> 3);
        if (key === bgKey) { br += data[i]; bg += data[i + 1]; bb += data[i + 2]; m++; }
      }
      const bgc = [br / m, bg / m, bb / m].map(Math.round);
      let fg = [0, 0, 0], far = -1;
      for (let i = 0; i < data.length; i += 4) {
        const d = (data[i] - bgc[0]) ** 2 + (data[i + 1] - bgc[1]) ** 2 + (data[i + 2] - bgc[2]) ** 2;
        if (d > far) { far = d; fg = [data[i], data[i + 1], data[i + 2]]; }
      }
      return { bg: toHex(...bgc), fg: far > 900 ? toHex(...fg) : "#000000" };
    } catch {
      return fallback;
    }
  }

  // ===================== Images & signatures =====================
  async pickImage() {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/png,image/jpeg" });
    const file = await new Promise((resolve) => { input.onchange = () => resolve(input.files[0]); input.oncancel = () => resolve(null); input.click(); });
    if (!file) { if (this.tool === "image") this.setTool("edittext"); return; }
    const src = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
    const img = await loadImage(src);
    // PNG/JPEG go in as they are; anything else becomes PNG
    this.pendingImage = { src: /^data:image\/(png|jpeg)/.test(src) ? src : toPng(img), w: img.naturalWidth, h: img.naturalHeight };
    this.app.toast("Click on the page to place the image.");
  }

  async pickSignature() {
    const sig = await this.signature.open();
    if (!sig) { if (this.tool === "signature") this.setTool("edittext"); return; }
    this.pendingImage = sig;
    this.app.toast("Click on the page to place your signature.");
  }

  // ===================== Crop =====================
  renderCropBox(tab, layer, o) {
    let box = layer.querySelector(".crop-box");
    if (!box) { box = document.createElement("div"); box.className = "crop-box"; layer.append(box); }
    const [x1, y1] = this.toPx(tab, o.page, o.rect[0], o.rect[3]);
    const [x2, y2] = this.toPx(tab, o.page, o.rect[2], o.rect[1]);
    Object.assign(box.style, { left: `${x1}px`, top: `${y1}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
  }

  confirmCrop(tab, n, layer, o) {
    const box = layer.querySelector(".crop-box");
    const bar = document.createElement("div");
    bar.className = "crop-actions";
    bar.innerHTML = `<button class="primary" data-a="one">Crop this page</button><button class="ghost" data-a="all">All pages</button><button class="ghost" data-a="cancel">Cancel</button>`;
    box.append(bar);
    bar.addEventListener("pointerdown", (e) => e.stopPropagation());
    bar.addEventListener("click", async (e) => {
      const a = e.target.closest("button")?.dataset.a;
      if (!a) return;
      box.remove();
      if (a === "cancel") return;
      const pages = a === "all" ? [...Array(tab.pdfDoc.numPages).keys()].map((i) => i + 1) : [n];
      await this.applyBytesOp((bytes, info) => ops.cropPages(bytes, pages, o.rect, info, n), a === "all" ? "Cropped all pages" : `Cropped page ${n}`);
    });
  }

  // ===================== Undo / redo =====================
  pushUndo(tab, entry) {
    tab.edit.undo.push(entry);
    tab.edit.redo = [];
    // keep memory in check: at most 5 full-document snapshots, 100 steps in total
    while (tab.edit.undo.filter((u) => u.bytes).length > 5) {
      tab.edit.undo.splice(tab.edit.undo.findIndex((u) => u.bytes), 1);
    }
    if (tab.edit.undo.length > 100) tab.edit.undo.shift();
    tab.refreshDirty();
  }

  async undo(redo = false) {
    const tab = this.tab;
    if (!tab || this.busy) return;
    const from = redo ? tab.edit.redo : tab.edit.undo;
    const to = redo ? tab.edit.undo : tab.edit.redo;
    const entry = from.pop();
    if (!entry) return this.app.toast(redo ? "Nothing to redo" : "Nothing to undo");
    this.commitTyping();
    this.select(null);
    if (entry.bytes) {
      this.busy = true;
      try {
        to.push({ bytes: await tab.save(), objects: tab.edit.objects.map(clone) });
        tab.edit.objects = entry.objects.map(clone);
        tab._lines = null; tab._mats = null;
        await tab.reload(entry.bytes);
      } finally { this.busy = false; }
    } else {
      to.push({ objects: tab.edit.objects.map(clone) });
      tab.edit.objects = entry.objects.map(clone);
      // lines whose edit was undone become editable again
      for (const [, p] of tab._lines || []) p.then((ls) => ls.forEach((l) => { l.taken = tab.edit.objects.some((o) => o.lineKey === `${l.x}|${l.base}`); }));
    }
    tab.refreshDirty();
    this.renderAll(tab);
    this.organizer.refresh();
  }

  deleteSelected() {
    const tab = this.tab;
    const o = tab && this.object(tab, this.selected);
    if (!o) return false;
    this.pushUndo(tab, { objects: tab.edit.objects.map(clone) });
    tab.edit.objects = tab.edit.objects.filter((x) => x !== o);
    if (o.lineKey) for (const [, p] of tab._lines || []) p.then((ls) => ls.forEach((l) => { if (`${l.x}|${l.base}` === o.lineKey) l.taken = false; }));
    this.select(null);
    this.renderPage(tab, o.page);
    tab.refreshDirty();
    return true;
  }

  // ===================== Whole-document operations =====================
  /**
   * Run a pdf-lib operation on the current document. Pending edit objects and annotations
   * are written into the PDF first, then the result is shown in place (and can be undone).
   */
  async applyBytesOp(fn, doneMessage) {
    const tab = this.tab;
    if (!tab || this.busy) return false;
    this.busy = true;
    this.commitTyping();
    this.select(null);
    this.app.toast("Working…");
    try {
      const before = await tab.save();
      const objects = tab.edit.objects.map(clone);
      let bytes = before;
      let info = await tab.pageInfo();
      if (objects.length) bytes = await ops.flattenObjects(bytes, objects, info);
      const out = await fn(bytes, info);
      if (!out) return false;
      tab.edit.objects = [];
      this.pushUndo(tab, { bytes: before, objects });
      tab._lines = null; tab._mats = null;
      await tab.reload(out);
      this.renderAll(tab);
      if (doneMessage) this.app.toast(doneMessage);
      return true;
    } catch (e) {
      platform.log(`edit operation failed: ${e?.stack || e}`);
      this.app.toast(e instanceof ops.EncryptedError ? e.message : `Could not apply: ${e.message}`, true);
      return false;
    } finally {
      this.busy = false;
    }
  }

  async watermark() {
    const dlg = $("#dlgWatermark");
    dlg.returnValue = "";
    dlg.showModal();
    await new Promise((r) => dlg.addEventListener("close", r, { once: true }));
    if (dlg.returnValue !== "ok") return;
    const opts = {
      text: $("#wmText").value || "TASLAK", size: +$("#wmSize").value || 60, color: $("#wmColor").value,
      opacity: (+$("#wmOpacity").value || 20) / 100, angle: +$("#wmAngle").value || 0,
    };
    await this.applyBytesOp((bytes, info) => ops.addWatermark(bytes, opts, info), "Watermark added");
  }

  async headerFooter() {
    const dlg = $("#dlgHeaderFooter");
    dlg.returnValue = "";
    dlg.showModal();
    await new Promise((r) => dlg.addEventListener("close", r, { once: true }));
    if (dlg.returnValue !== "ok") return;
    const opts = {
      text: $("#hfText").value || "{n}", position: $("#hfPos").value, size: +$("#hfSize").value || 10,
      color: $("#hfColor").value, margin: +$("#hfMargin").value || 28, start: +$("#hfStart").value || 1,
      from: Math.max(1, +$("#hfFrom").value || 1), fileName: this.tab.name,
    };
    await this.applyBytesOp((bytes, info) => ops.addHeaderFooter(bytes, opts, info), "Header / footer added");
  }

  // ===================== Properties bar =====================
  bindUI() {
    for (const b of $$("[data-edit-tool]")) b.addEventListener("click", () => this.setTool(b.dataset.editTool));
    $("#editDone").onclick = () => this.exit();
    $("#editUndo").onclick = () => this.undo(false);
    $("#editRedo").onclick = () => this.undo(true);
    $("#editOrganize").onclick = () => this.organizer.open(this.tab);
    $("#editWatermark").onclick = () => this.watermark();
    $("#editHeaderFooter").onclick = () => this.headerFooter();
    $("#propFont").innerHTML = FONTS.map((f) => `<option style="font-family:'${f}'">${f}</option>`).join("");

    const onProp = (key, read) => (e) => this.setProp(key, read(e.target));
    $("#propFont").addEventListener("change", onProp("font", (t) => t.value));
    $("#propSize").addEventListener("change", onProp("size", (t) => Math.max(4, Math.min(200, +t.value || 12))));
    $("#propBold").addEventListener("click", () => this.setProp("bold", !$("#propBold").classList.contains("active")));
    $("#propItalic").addEventListener("click", () => this.setProp("italic", !$("#propItalic").classList.contains("active")));
    $("#propColor").addEventListener("input", onProp("color", (t) => t.value));
    $("#propStroke").addEventListener("input", onProp("stroke", (t) => t.value));
    $("#propFillOn").addEventListener("change", () => this.setProp("fill", $("#propFillOn").checked ? $("#propFill").value : ""));
    $("#propFill").addEventListener("input", (e) => { $("#propFillOn").checked = true; this.setProp("fill", e.target.value); });
    $("#propWidth").addEventListener("input", onProp("width", (t) => +t.value));
    $("#propOpacity").addEventListener("input", onProp("opacity", (t) => +t.value / 100));
    $("#propWhite").addEventListener("input", onProp("fill", (t) => t.value));
    $("#propDelete").addEventListener("click", () => this.deleteSelected());
    // keep focus (and the text caret) inside the text being edited when using the bar
    for (const id of ["#propBold", "#propItalic", "#propDelete"]) $(id).addEventListener("mousedown", (e) => e.preventDefault());
  }

  /** Change a property of the selected object (and the default for new ones). */
  setProp(key, value) {
    const tab = this.tab;
    const o = tab && this.object(tab, this.selected);
    const isText = o ? o.type === "text" || o.type === "textedit" : ["edittext", "text"].includes(this.tool);
    if (isText && ["font", "size", "bold", "italic", "color"].includes(key)) { this.prefs.text[key] = value; }
    else if (["stroke", "fill", "width", "opacity"].includes(key) && (!o || o.type !== "whiteout")) { this.prefs.shape[key] = value; }
    this.savePrefs();
    if (o) {
      const now = Date.now();
      if (!(this.lastPropUndo && this.lastPropUndo.id === o.id && this.lastPropUndo.key === key && now - this.lastPropUndo.t < 1500)) {
        this.pushUndo(tab, { objects: tab.edit.objects.map(clone) });
      }
      this.lastPropUndo = { id: o.id, key, t: now };
      o[key] = value;
      if (isText && ["font", "bold", "italic"].includes(key)) {
        // keep the first baseline where it was when the font changes
        const base = o.rect[3] - o.baseline * o.size;
        o.baseline = baselineRatio(o.font, o.bold, o.italic);
        o.rect = [o.rect[0], o.rect[1], o.rect[2], base + o.baseline * o.size];
      } else if (isText && key === "size") {
        const base = o.rect[3] - o.baseline * (o._prevSize || o.size);
        o.rect = [o.rect[0], o.rect[1], o.rect[2], base + o.baseline * value];
      }
      o._prevSize = o.size;
      this.renderPage(tab, o.page);
      const t = this.layerFor(tab, o.page)?.querySelector(`.edit-obj[data-id="${o.id}"] .edit-text`);
      if (t) this.measureText(tab, o, t);
    }
    this.renderProps();
  }

  renderProps() {
    const tab = this.tab;
    const o = tab && this.object(tab, this.selected);
    const kind = o
      ? (o.type === "text" || o.type === "textedit" ? "text" : o.type === "whiteout" ? "whiteout" : o.type === "image" ? "image" : "shape")
      : ["edittext", "text"].includes(this.tool) ? "text"
      : ["rect", "ellipse", "line", "arrow"].includes(this.tool) ? "shape" : "";
    $("#propsText").hidden = kind !== "text";
    $("#propsShape").hidden = kind !== "shape";
    $("#propsWhite").hidden = kind !== "whiteout";
    $("#propDelete").hidden = !o;
    const hasFill = o ? !["line", "arrow"].includes(o.type) : !["line", "arrow"].includes(this.tool);
    $("#propFillWrap").hidden = !hasFill;
    if (kind === "text") {
      const v = o || this.prefs.text;
      $("#propFont").value = FONTS.includes(v.font) ? v.font : "Arial";
      $("#propSize").value = v.size;
      $("#propBold").classList.toggle("active", !!v.bold);
      $("#propItalic").classList.toggle("active", !!v.italic);
      $("#propColor").value = v.color;
    } else if (kind === "shape") {
      const v = o || this.prefs.shape;
      $("#propStroke").value = v.stroke || "#000000";
      $("#propFillOn").checked = !!v.fill;
      if (v.fill) $("#propFill").value = v.fill;
      $("#propWidth").value = v.width;
      $("#propOpacity").value = Math.round((v.opacity ?? 1) * 100);
    } else if (kind === "whiteout") {
      $("#propWhite").value = o.fill;
    }
    const u = tab?.edit;
    $("#editUndo").disabled = !u?.undo.length;
    $("#editRedo").disabled = !u?.redo.length;
    const pending = tab ? tab.pendingEdits().length : 0;
    $("#editPending").textContent = pending ? `${pending} change${pending > 1 ? "s" : ""} — saved into the PDF with Ctrl+S` : "";
  }

  // ===================== Keyboard =====================
  /** Returns true when edit mode handled the key. */
  handleKey(e) {
    if (!this.active) return false;
    if (this.organizer.isOpen) return this.organizer.handleKey(e);
    const typing = document.activeElement?.classList?.contains("edit-text");
    const mod = e.ctrlKey || e.metaKey;
    if (typing) return false; // the text box handles its own keys (incl. native undo)
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); this.undo(e.shiftKey); return true; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); this.undo(true); return true; }
    if (mod) return false;
    if ((e.key === "Delete" || e.key === "Backspace") && this.selected != null) { e.preventDefault(); return this.deleteSelected(); }
    if (e.key === "Escape") {
      e.preventDefault();
      if (this.selected != null) this.select(null);
      else if (this.tool !== "edittext") this.setTool("edittext");
      else this.exit();
      return true;
    }
    if (this.selected != null && e.key.startsWith("Arrow")) { // nudge
      e.preventDefault();
      const tab = this.tab, o = this.object(tab, this.selected);
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
      const before = clone(o);
      this.transform(o, before, null, d[0], d[1]);
      if (o.pts) { o.pts = [before.pts[0] + d[0], before.pts[1] + d[1], before.pts[2] + d[0], before.pts[3] + d[1]]; }
      this.pushUndo(tab, { objects: this.snapshotWith(tab, o, before) });
      this.renderPage(tab, o.page);
      return true;
    }
    return /^[a-z]$/i.test(e.key); // swallow annotation-tool letters while editing
  }

  /** After a save wrote the objects into the file. */
  afterSave(tab) {
    tab.edit.objects = [];
    tab.edit.undo = [];
    tab.edit.redo = [];
    tab._lines = null;
    tab._mats = null;
    this.selected = null;
    this.renderAll(tab);
    this.renderProps();
  }
}

function loadImage(src) {
  return new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
}
function toPng(img) {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext("2d").drawImage(img, 0, 0);
  return c.toDataURL("image/png");
}
