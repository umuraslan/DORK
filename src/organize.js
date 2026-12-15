// "Organize pages": a grid of all pages to reorder (drag & drop), rotate, delete,
// duplicate, insert (blank or from another PDF) and extract pages.
import * as ops from "./pdf-edit.js";
import * as platform from "./platform.js";

const $ = (s) => document.querySelector(s);
const THUMB_W = 150;

export class Organizer {
  isOpen = false;
  selection = new Set(); // 0-based page indices
  anchor = null;

  constructor(edit) {
    this.edit = edit;
    this.view = $("#organizeView");
    this.grid = $("#organizeGrid");
    for (const b of this.view.querySelectorAll("[data-org]")) b.addEventListener("click", () => this.run(b.dataset.org));
    this.grid.addEventListener("click", (e) => { if (e.target === this.grid) { this.selection.clear(); this.paintSelection(); } });
  }

  get tab() { return this.edit.tab; }

  open(tab) {
    if (!tab) return;
    this.isOpen = true;
    this.view.hidden = false;
    this.selection = new Set([tab.viewer.currentPageNumber - 1]);
    this.anchor = tab.viewer.currentPageNumber - 1;
    this.build();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.view.hidden = true;
    this.observer?.disconnect();
    this.grid.replaceChildren();
    const first = Math.min(...this.selection);
    if (this.tab && Number.isFinite(first)) this.tab.viewer.currentPageNumber = first + 1;
  }

  refresh() { if (this.isOpen) this.build(); }

  async build() {
    const tab = this.tab;
    if (!tab) return this.close();
    const pdf = tab.pdfDoc;
    const gen = (this.gen = (this.gen || 0) + 1);
    this.observer?.disconnect();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this.renderThumb(e.target, gen);
    }, { root: this.grid, rootMargin: "300px" });
    const first = await pdf.getPage(1);
    const vp = first.getViewport({ scale: 1 });
    const h = Math.round((THUMB_W * vp.height) / vp.width);
    const items = [];
    for (let i = 0; i < pdf.numPages; i++) {
      const el = document.createElement("div");
      el.className = "org-page";
      el.draggable = true;
      el.dataset.index = i;
      el.innerHTML = `<div class="org-frame" style="width:${THUMB_W}px;height:${h}px"></div><span>${i + 1}</span>`;
      el.addEventListener("click", (e) => this.onClick(i, e));
      el.addEventListener("dblclick", () => { this.selection = new Set([i]); this.close(); });
      this.bindDrag(el, i);
      items.push(el);
      this.observer.observe(el);
    }
    this.grid.replaceChildren(...items);
    $("#organizeCount").textContent = `${pdf.numPages} pages`;
    this.paintSelection();
  }

  async renderThumb(el, gen) {
    if (el._done) return;
    el._done = true;
    const i = +el.dataset.index;
    const page = await this.tab.pdfDoc.getPage(i + 1);
    const base = page.getViewport({ scale: 1 });
    const dpr = window.devicePixelRatio || 1;
    const vp = page.getViewport({ scale: (THUMB_W * dpr) / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise.catch(() => {});
    if (gen !== this.gen) return;
    const frame = el.querySelector(".org-frame");
    frame.style.height = `${Math.round((THUMB_W * base.height) / base.width)}px`;
    frame.replaceChildren(canvas);
  }

  onClick(i, e) {
    if (e.shiftKey && this.anchor != null) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      if (!(e.ctrlKey || e.metaKey)) this.selection.clear();
      for (let k = a; k <= b; k++) this.selection.add(k);
    } else if (e.ctrlKey || e.metaKey) {
      this.selection.has(i) ? this.selection.delete(i) : this.selection.add(i);
      this.anchor = i;
    } else {
      this.selection = new Set([i]);
      this.anchor = i;
    }
    this.paintSelection();
  }

  paintSelection() {
    for (const el of this.grid.children) el.classList.toggle("selected", this.selection.has(+el.dataset.index));
    const n = this.selection.size;
    $("#organizeSel").textContent = n ? `${n} selected` : "";
    for (const b of this.view.querySelectorAll("[data-needs-sel]")) b.disabled = !n;
  }

  bindDrag(el, i) {
    el.addEventListener("dragstart", (e) => {
      if (!this.selection.has(i)) { this.selection = new Set([i]); this.paintSelection(); }
      e.dataTransfer.setData("text/x-folio-pages", "1");
      e.dataTransfer.effectAllowed = "move";
      this.dragging = true;
    });
    el.addEventListener("dragend", () => { this.dragging = false; this.clearDrop(); });
    el.addEventListener("dragover", (e) => {
      if (!this.dragging) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      this.clearDrop();
      el.classList.add(after ? "drop-after" : "drop-before");
      this.dropAt = after ? i + 1 : i;
    });
    el.addEventListener("drop", (e) => {
      if (!this.dragging) return;
      e.preventDefault();
      this.clearDrop();
      this.moveSelectionTo(this.dropAt);
    });
  }

  clearDrop() {
    for (const el of this.grid.querySelectorAll(".drop-before,.drop-after")) el.classList.remove("drop-before", "drop-after");
  }

  async moveSelectionTo(at) {
    const n = this.tab.pdfDoc.numPages;
    const moving = [...this.selection].sort((a, b) => a - b);
    const rest = [...Array(n).keys()].filter((k) => !this.selection.has(k));
    const insertAt = rest.filter((k) => k < at).length;
    const order = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
    if (order.every((v, k) => v === k)) return;
    const ok = await this.edit.applyBytesOp((bytes) => ops.reorderPages(bytes, order), "Pages moved");
    if (ok) {
      this.selection = new Set(moving.map((_, k) => insertAt + k));
      this.build();
    }
  }

  async run(cmd) {
    const tab = this.tab;
    if (!tab) return;
    const sel = [...this.selection].sort((a, b) => a - b);
    const last = sel.length ? sel.at(-1) : tab.pdfDoc.numPages - 1;
    let ok = false;
    switch (cmd) {
      case "close": return this.close();
      case "rotate-left": ok = await this.edit.applyBytesOp((b) => ops.rotatePages(b, sel, -90), "Rotated"); break;
      case "rotate-right": ok = await this.edit.applyBytesOp((b) => ops.rotatePages(b, sel, 90), "Rotated"); break;
      case "delete": {
        if (sel.length >= tab.pdfDoc.numPages) return this.edit.app.toast("A PDF needs at least one page.", true);
        ok = await this.edit.applyBytesOp((b) => ops.deletePages(b, sel), `${sel.length} page${sel.length > 1 ? "s" : ""} deleted`);
        if (ok) this.selection = new Set([Math.min(sel[0], tab.pdfDoc.numPages - 1)]);
        break;
      }
      case "duplicate":
        ok = await this.edit.applyBytesOp((b) => ops.duplicatePages(b, sel), "Duplicated");
        break;
      case "blank":
        ok = await this.edit.applyBytesOp((b) => ops.insertBlankPage(b, last + 1), "Blank page inserted");
        if (ok) this.selection = new Set([last + 1]);
        break;
      case "insert": {
        const files = await platform.pickFiles();
        if (!files.length) return;
        ok = await this.edit.applyBytesOp(async (b) => {
          let out = b;
          let at = last + 1;
          for (const f of files) {
            out = await ops.insertPdf(out, at, f.data);
            at += await ops.pageCount(f.data);
          }
          return out;
        }, `Inserted ${files.map((f) => f.name).join(", ")}`);
        break;
      }
      case "extract": {
        const bytes = await tab.save();
        const out = await ops.extractPages(bytes, sel);
        const base = tab.name.replace(/\.pdf$/i, "");
        const range = sel.length === 1 ? `p${sel[0] + 1}` : `p${sel[0] + 1}-${sel.at(-1) + 1}`;
        const name = `${base} (${range}).pdf`;
        const dir = tab.path ? tab.path.replace(/[^\\/]*$/, "") : "";
        try {
          const r = await platform.saveBytes(out, { path: dir + name, name, saveAs: true });
          if (r) this.edit.app.toast(`Saved ${sel.length} page${sel.length > 1 ? "s" : ""} as a new PDF`);
        } catch (e) { this.edit.app.toast(`Could not save: ${e.message}`, true); }
        return;
      }
    }
    if (ok) this.build();
  }

  handleKey(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") { e.preventDefault(); this.close(); return true; }
    if (e.key === "Delete") { e.preventDefault(); this.run("delete"); return true; }
    if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); this.selection = new Set([...Array(this.tab.pdfDoc.numPages).keys()]); this.paintSelection(); return true; }
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); this.edit.undo(e.shiftKey); return true; }
    return !mod;
  }
}
