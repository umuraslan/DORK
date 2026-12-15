// Sidebar content: page thumbnails, bookmarks (outline) and the annotation list.
import { pdfjsLib } from "./pdfjs.js";

const THUMB_W = 140;
const SKIP_ANNOTS = new Set(["Link", "Widget", "Popup"]);
const icon = (id) => `<svg class="icon"><use href="#${id}"/></svg>`;

export class Thumbnails {
  constructor(tab) {
    this.tab = tab;
    this.el = document.createElement("div");
    this.el.style.display = "contents";
    this.items = [];
    this.queue = Promise.resolve();
    this.generation = 0;
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this.#render(e.target._index);
    }, { root: document.getElementById("panel-thumbs"), rootMargin: "400px 0px" });
    this.#build();
  }

  async #build() {
    const pdf = this.tab.pdfDoc;
    const first = await pdf.getPage(1);
    const vp = first.getViewport({ scale: 1, rotation: this.tab.viewer.pagesRotation || 0 });
    const h = Math.round(THUMB_W * vp.height / vp.width);
    for (let i = 1; i <= pdf.numPages; i++) {
      const item = document.createElement("div");
      item.className = "thumb";
      item.innerHTML = `<div class="frame" style="width:${THUMB_W}px;height:${h}px"></div><span>${i}</span>`;
      item._index = i;
      item.addEventListener("click", () => { this.tab.viewer.currentPageNumber = i; });
      this.items.push(item);
      this.el.append(item);
      this.observer.observe(item);
    }
    this.setCurrent(this.tab.viewer.currentPageNumber || 1);
  }

  #render(i) {
    const item = this.items[i - 1];
    if (!item || item._done) return;
    item._done = true;
    const gen = this.generation;
    this.queue = this.queue.then(async () => {
      if (gen !== this.generation) return;
      try {
        const page = await this.tab.pdfDoc.getPage(i);
        const rotation = (page.rotate + (this.tab.viewer.pagesRotation || 0)) % 360;
        const base = page.getViewport({ scale: 1, rotation });
        const dpr = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: (THUMB_W * dpr) / base.width, rotation });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        if (gen !== this.generation) return;
        const frame = item.querySelector(".frame");
        frame.style.height = `${Math.round(THUMB_W * base.height / base.width)}px`;
        frame.replaceChildren(canvas);
      } catch (e) {
        item._done = false;
        console.warn("thumbnail", i, e);
      }
    });
  }

  setCurrent(n) {
    this.current?.classList.remove("current");
    this.current = this.items[n - 1];
    if (!this.current) return;
    this.current.classList.add("current");
    if (this.el.isConnected) this.current.scrollIntoView({ block: "nearest" });
  }

  invalidate() {
    this.generation++;
    this.queue = Promise.resolve();
    for (const item of this.items) {
      item._done = false;
      item.querySelector(".frame").replaceChildren();
      this.observer.unobserve(item);
      this.observer.observe(item);
    }
  }

  attach(panel) {
    panel.replaceChildren(this.el);
    // Re-observe so visible thumbnails render now that they are on screen.
    for (const item of this.items) { this.observer.unobserve(item); this.observer.observe(item); }
    this.current?.scrollIntoView({ block: "center" });
  }

  destroy() { this.generation++; this.observer.disconnect(); }
}

export async function buildOutline(tab, el) {
  const outline = await tab.pdfDoc.getOutline().catch(() => null);
  if (!outline?.length) {
    el.innerHTML = `<div class="empty">This document has no bookmarks.</div>`;
    return;
  }
  const make = (items, depth) => {
    const ul = document.createElement("ul");
    if (depth === 0) ul.className = "outline-tree";
    for (const item of items) {
      const li = document.createElement("li");
      const row = document.createElement("div");
      row.className = "outline-item";
      const hasKids = item.items?.length > 0;
      const tw = document.createElement("button");
      tw.className = "twisty" + (hasKids ? "" : " leaf");
      tw.innerHTML = icon("i-right");
      const a = document.createElement("a");
      a.textContent = item.title || "(untitled)";
      a.title = item.title || "";
      if (item.bold) a.style.fontWeight = "700";
      if (item.italic) a.style.fontStyle = "italic";
      a.addEventListener("click", () => {
        if (item.url) window.open(item.url, "_blank");
        else if (item.dest) tab.linkService.goToDestination(item.dest);
      });
      row.append(tw, a);
      li.append(row);
      if (hasKids) {
        const open = depth === 0 && item.count >= 0;
        li.classList.toggle("collapsed", !open);
        tw.classList.toggle("open", open);
        tw.addEventListener("click", () => {
          tw.classList.toggle("open", li.classList.toggle("collapsed") === false);
        });
        li.append(make(item.items, depth + 1));
      }
      ul.append(li);
    }
    return ul;
  };
  el.replaceChildren(make(outline, 0));
}

export async function buildComments(tab, el) {
  el.innerHTML = `<div class="empty">Scanning annotations…</div>`;
  const pdf = tab.pdfDoc;
  const found = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const annots = await page.getAnnotations({ intent: "display" }).catch(() => []);
    for (const a of annots) {
      if (SKIP_ANNOTS.has(a.subtype)) continue;
      found.push({ page: i, annot: a });
    }
  }
  if (!found.length) {
    el.innerHTML = `<div class="empty">No annotations in the saved document.<br><br><small>New highlights and drawings appear here after saving and reopening.</small></div>`;
    return;
  }
  el.replaceChildren(...found.map(({ page, annot }) => {
    const d = document.createElement("div");
    d.className = "comment-item";
    const text = annot.contentsObj?.str || annot.contents || annot.textContent?.join(" ") || "";
    const author = annot.titleObj?.str || annot.title || "";
    const date = annot.modificationDate ? pdfjsLib.PDFDateString.toDateObject(annot.modificationDate) : null;
    d.innerHTML = `<div class="meta"><span class="kind"></span><span>p. ${page}</span></div><div class="body"></div><div class="meta"><span class="author"></span><span class="date"></span></div>`;
    d.querySelector(".kind").textContent = annot.subtype.replace(/([a-z])([A-Z])/g, "$1 $2");
    d.querySelector(".body").textContent = text || "—";
    d.querySelector(".author").textContent = author;
    d.querySelector(".date").textContent = date ? date.toLocaleDateString() : "";
    d.addEventListener("click", () => {
      const r = annot.rect;
      tab.viewer.scrollPageIntoView({ pageNumber: page, destArray: [null, { name: "XYZ" }, r[0] - 20, r[3] + 40, null] });
    });
    return d;
  }));
}
