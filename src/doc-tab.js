// One open document: its own viewer, event bus, find controller and sidebar content.
import { pdfjsLib, viewerLib, PDFJS_BASE } from "./pdfjs.js";
import { Thumbnails, buildOutline, buildComments } from "./sidebar.js";
import { settings, docKey, getPosition, setPosition } from "./settings.js";
import { textState } from "./pdf-edit.js";

const { EventBus, PDFViewer, PDFLinkService, PDFFindController, LinkTarget } = viewerLib;
const { AnnotationEditorType: AET, PasswordResponses } = pdfjsLib;

const HIGHLIGHT_COLORS = "yellow=#FFE45C,green=#7BEA9E,blue=#7CD4FF,pink=#FFA8D5,orange=#FFB067,red=#FF6B6B";
let nextId = 1;

export const TOOL_MODES = {
  select: AET.NONE, hand: AET.NONE, highlight: AET.HIGHLIGHT, ink: AET.INK, freetext: AET.FREETEXT, stamp: AET.STAMP,
};

export class DocTab {
  constructor(app, file) {
    this.id = nextId++;
    this.app = app;
    this.name = file.name;
    this.path = file.path;
    this.size = file.data.byteLength;
    this.key = docKey(file.path || file.name, this.size);
    this.dirty = false;
    this.annotDirty = false; // PDF.js annotations changed
    this.bytesDirty = false; // pages edited (reordered, rotated, cropped, …) since the last save
    this.edit = { objects: [], undo: [], redo: [] }; // edit-mode objects not yet written into the PDF
    this.keepView = null;
    this.tool = "select";
    this.pdfDoc = null;
    this.uiManager = null;
    this.pendingStamp = false;
    this.sidebarPanel = "thumbs";
    this.commentsBuilt = false;

    this.container = Object.assign(document.createElement("div"), { className: "doc-view", tabIndex: 0 });
    this.viewerEl = Object.assign(document.createElement("div"), { className: "pdfViewer" });
    this.container.append(this.viewerEl);
    this.loadingEl = Object.assign(document.createElement("div"), { className: "loading", innerHTML: '<div class="spinner"></div>' });

    const eventBus = (this.eventBus = new EventBus());
    this.linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
    this.findController = new PDFFindController({ eventBus, linkService: this.linkService });
    this.viewer = new PDFViewer({
      container: this.container,
      viewer: this.viewerEl,
      eventBus,
      linkService: this.linkService,
      findController: this.findController,
      annotationEditorMode: AET.NONE,
      annotationEditorHighlightColors: HIGHLIGHT_COLORS,
      enableHighlightFloatingButton: true,
      imageResourcesPath: PDFJS_BASE + "web/images/",
    });
    this.linkService.setViewer(this.viewer);

    this.outlineEl = document.createElement("div");
    this.commentsEl = document.createElement("div");
    this.thumbs = null;

    eventBus.on("annotationeditoruimanager", ({ uiManager }) => { this.uiManager = uiManager; });
    eventBus.on("pagesinit", () => this.#onPagesInit());
    eventBus.on("pagechanging", ({ pageNumber }) => {
      this.thumbs?.setCurrent(pageNumber);
      this.#rememberSoon();
      this.#emit("page");
    });
    eventBus.on("scalechanging", () => { this.#rememberSoon(); this.#emit("scale"); });
    eventBus.on("rotationchanging", () => { this.thumbs?.invalidate(); this.#emit("page"); });
    eventBus.on("updatefindmatchescount", ({ matchesCount }) => this.#emit("findcount", matchesCount));
    eventBus.on("updatefindcontrolstate", (e) => this.#emit("findstate", e));
    eventBus.on("annotationeditormodechanged", ({ mode }) => this.#onEditorModeChanged(mode));

    this.#setupHandTool();
    this.#setupWheelZoom();
  }

  #emit(type, detail) { if (this.app.active === this) this.app.onTabEvent(this, type, detail); }

  async load(data) {
    this.container.append(this.loadingEl);
    this.size = data.byteLength;
    const task = pdfjsLib.getDocument({
      data,
      password: this.password,
      cMapUrl: PDFJS_BASE + "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: PDFJS_BASE + "standard_fonts/",
      wasmUrl: PDFJS_BASE + "wasm/",
      iccUrl: PDFJS_BASE + "iccs/",
      enableXfa: true,
      fontExtraProperties: true, // real font names, so edited text keeps its font family
    });
    this.loadingTask = task;
    task.onPassword = async (update, reason) => {
      const pw = await this.app.askPassword(this.name, reason === PasswordResponses.INCORRECT_PASSWORD);
      if (pw === null) { this.cancelled = true; task.destroy(); } else { this.password = pw; update(pw); }
    };
    try {
      this.pdfDoc = await task.promise;
    } finally {
      this.loadingEl.remove();
    }

    const storage = this.pdfDoc.annotationStorage;
    storage.onSetModified = () => { this.annotDirty = true; this.refreshDirty(); };
    storage.onResetModified = () => { this.annotDirty = false; this.refreshDirty(); };

    this.viewer.setDocument(this.pdfDoc);
    this.linkService.setDocument(this.pdfDoc, null);
    this.thumbs = new Thumbnails(this);
    buildOutline(this, this.outlineEl);
    this.#emit("loaded");
  }

  /** Show new bytes in place of the current document (after an edit), keeping the view. */
  async reload(bytes, { markDirty = true } = {}) {
    const v = this.viewer;
    this.keepView = { page: v.currentPageNumber, scale: v.currentScaleValue, rotation: v.pagesRotation, top: this.container.scrollTop, left: this.container.scrollLeft };
    const oldTask = this.loadingTask;
    this.thumbs?.destroy();
    this.thumbs = null;
    this.commentsBuilt = false;
    this.uiManager = null;
    this.tool = "select";
    this.annotDirty = false;
    await this.load(bytes);
    oldTask?.destroy();
    this.bytesDirty = markDirty;
    this.refreshDirty();
  }

  #onPagesInit() {
    const v = this.viewer;
    v.scrollMode = +settings.scroll;
    v.spreadMode = +settings.spread;
    const keep = this.keepView;
    this.keepView = null;
    const pos = keep || (settings.remember ? getPosition(this.key) : null);
    if (keep) {
      v.currentScaleValue = keep.scale;
      v.pagesRotation = keep.rotation || 0;
      v.currentPageNumber = Math.min(keep.page, v.pagesCount);
      requestAnimationFrame(() => { this.container.scrollTop = keep.top; this.container.scrollLeft = keep.left; });
    } else if (pos) {
      v.currentScaleValue = pos.scale ?? settings.zoom;
      if (pos.rotation) v.pagesRotation = pos.rotation;
      if (pos.page > 1 && pos.page <= v.pagesCount) v.currentPageNumber = pos.page;
    } else {
      v.currentScaleValue = settings.zoom;
    }
    this.applyReadingMode();
    this.#emit("page");
    this.#emit("scale");
  }

  #rememberTimer = 0;
  #rememberSoon() {
    clearTimeout(this.#rememberTimer);
    this.#rememberTimer = setTimeout(() => this.remember(), 600);
  }
  remember() {
    if (!this.pdfDoc || !settings.remember) return;
    const v = this.viewer;
    setPosition(this.key, { page: v.currentPageNumber, scale: v.currentScaleValue, rotation: v.pagesRotation });
  }

  /** Unsaved = annotation changes, page edits, or edit-mode objects not yet written. */
  /** Edit-mode objects that would change the file (a line opened but left as it was doesn't). */
  pendingEdits() { return this.edit.objects.filter((o) => !(o.initial && o.initial === textState(o))); }

  refreshDirty() { this.setDirty(this.annotDirty || this.bytesDirty || this.pendingEdits().length > 0); }

  setDirty(d) {
    if (this.dirty === d) return;
    this.dirty = d;
    this.app.onTabEvent(this, "dirty");
  }

  /** Display→PDF matrices for every page (see pdf-edit.js). */
  async pageInfo() {
    const info = {};
    for (let n = 1; n <= this.pdfDoc.numPages; n++) {
      const page = await this.pdfDoc.getPage(n);
      const vp = page.getViewport({ scale: 1, rotation: page.rotate });
      const [a, b, c, d, e, f] = vp.transform;
      const D = [a, -b, c, -d, e, vp.height - f]; // user → display (y up)
      const det = D[0] * D[3] - D[1] * D[2];
      const M = [D[3] / det, -D[1] / det, -D[2] / det, D[0] / det, (D[2] * D[5] - D[3] * D[4]) / det, (D[1] * D[4] - D[0] * D[5]) / det];
      info[n] = { M, width: vp.width, height: vp.height };
    }
    return info;
  }

  applyReadingMode() {
    const mode = this.app.readingMode;
    this.container.classList.remove("read-night", "read-sepia", "read-contrast");
    if (mode !== "normal") this.container.classList.add(`read-${mode}`);
  }

  // ---- Tools ----
  setTool(tool) {
    if (!this.pdfDoc) return;
    this.tool = tool;
    this.container.classList.toggle("hand", tool === "hand");
    const mode = TOOL_MODES[tool];
    if (tool === "stamp") this.pendingStamp = true;
    if (this.viewer.annotationEditorMode !== AET.DISABLE) {
      if (this.viewer.annotationEditorMode === mode && tool === "stamp") this.#createStamp();
      else this.viewer.annotationEditorMode = { mode };
    }
  }

  #onEditorModeChanged(mode) {
    // The editor can change mode on its own (e.g. double-clicking an existing annotation).
    const tool = Object.keys(TOOL_MODES).find((t) => TOOL_MODES[t] === mode && t !== "hand") || "select";
    if (!(tool === "select" && this.tool === "hand")) this.tool = tool;
    this.container.classList.toggle("hand", this.tool === "hand");
    if (mode === AET.STAMP && this.pendingStamp) this.#createStamp();
    this.#emit("tool");
  }

  #createStamp() {
    this.pendingStamp = false;
    this.uiManager?.updateParams(pdfjsLib.AnnotationEditorParamsType.CREATE, undefined);
  }

  updateParam(type, value) { this.uiManager?.updateParams(type, value); }

  #setupHandTool() {
    const c = this.container;
    let start = null;
    c.addEventListener("pointerdown", (e) => {
      if (this.tool !== "hand" || e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY, left: c.scrollLeft, top: c.scrollTop };
      c.classList.add("grabbing");
      c.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    c.addEventListener("pointermove", (e) => {
      if (!start) return;
      c.scrollLeft = start.left - (e.clientX - start.x);
      c.scrollTop = start.top - (e.clientY - start.y);
    });
    const end = () => { start = null; c.classList.remove("grabbing"); };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
  }

  #setupWheelZoom() {
    let acc = 0;
    this.container.addEventListener("wheel", (e) => {
      if (!(e.ctrlKey || e.metaKey) || !this.pdfDoc) return;
      e.preventDefault();
      acc += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40;
      const factor = Math.exp(-acc / 400);
      if (Math.abs(factor - 1) < 0.02) return;
      acc = 0;
      this.viewer.updateScale({ drawingDelay: 300, scaleFactor: factor, origin: [e.clientX, e.clientY] });
    }, { passive: false });
  }

  // ---- Sidebar ----
  async showComments(panel) {
    if (!this.commentsBuilt) {
      this.commentsBuilt = true;
      await buildComments(this, this.commentsEl);
    }
    panel.replaceChildren(this.commentsEl);
  }

  // ---- Find ----
  find(query, opts, type = "") {
    this.eventBus.dispatch("find", {
      source: this, type, query,
      caseSensitive: opts.caseSensitive, entireWord: opts.entireWord, highlightAll: opts.highlightAll,
      findPrevious: !!opts.findPrevious, matchDiacritics: false,
    });
  }
  closeFind() { this.eventBus.dispatch("findbarclose", { source: this }); }

  /** Finish whatever is still being edited — a stroke being drawn, a text box being typed.
   *  PDF.js keeps those as drafts (not yet "unsaved changes") until the tool is left. */
  async commitDrafts() {
    const ui = this.uiManager;
    if (!ui) return;
    try { ui.commitOrRemove(); ui.unselectAll(); } catch (e) { console.warn("commit drafts", e); }
    await new Promise((r) => setTimeout(r, 0));
  }

  async save() {
    await this.commitDrafts();
    return this.pdfDoc.saveDocument();
  }

  async destroy() {
    this.remember();
    this.thumbs?.destroy();
    this.container.remove();
    try { this.viewer.setDocument(null); } catch {}
    await this.loadingTask?.destroy();
  }
}
