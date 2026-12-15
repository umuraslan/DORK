// Signature pad: draw with the mouse/pen or type your name. Recent signatures are kept for reuse.
const $ = (s) => document.querySelector(s);
const KEY = "folio.signatures.v1";

export class SignaturePad {
  constructor() {
    this.dlg = $("#dlgSignature");
    this.canvas = $("#sigCanvas");
    this.ctx = this.canvas.getContext("2d");
    this.mode = "draw";
    this.strokes = 0;
    for (const b of this.dlg.querySelectorAll("[data-sig-tab]")) b.addEventListener("click", () => this.setMode(b.dataset.sigTab));
    $("#sigClear").addEventListener("click", (e) => { e.preventDefault(); this.clear(); });
    $("#sigType").addEventListener("input", () => this.drawTyped());
    $("#sigFont").addEventListener("change", () => this.drawTyped());
    $("#sigColor").addEventListener("input", () => (this.mode === "type" ? this.drawTyped() : null));
    this.bindDrawing();
  }

  setMode(mode) {
    this.mode = mode;
    for (const b of this.dlg.querySelectorAll("[data-sig-tab]")) b.classList.toggle("active", b.dataset.sigTab === mode);
    $("#sigTypeRow").hidden = mode !== "type";
    this.clear();
    if (mode === "type") { this.drawTyped(); $("#sigType").focus(); }
  }

  clear() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.strokes = 0;
  }

  bindDrawing() {
    const c = this.canvas;
    let last = null;
    const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
    c.addEventListener("pointerdown", (e) => {
      if (this.mode !== "draw") return;
      c.setPointerCapture(e.pointerId);
      last = pos(e);
      this.strokes++;
    });
    c.addEventListener("pointermove", (e) => {
      if (!last) return;
      const p = pos(e);
      const ctx = this.ctx;
      ctx.strokeStyle = $("#sigColor").value;
      ctx.lineWidth = 2.6 * (e.pressure && e.pointerType === "pen" ? 0.5 + e.pressure : 1);
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(...last);
      ctx.lineTo(...p);
      ctx.stroke();
      last = p;
    });
    const end = () => { last = null; };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
  }

  drawTyped() {
    if (this.mode !== "type") return;
    this.clear();
    const text = $("#sigType").value.trim();
    if (!text) return;
    const ctx = this.ctx;
    let size = 84;
    ctx.font = `${size}px ${$("#sigFont").value}`;
    while (ctx.measureText(text).width > this.canvas.width - 40 && size > 20) { size -= 4; ctx.font = `${size}px ${$("#sigFont").value}`; }
    ctx.fillStyle = $("#sigColor").value;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(text, this.canvas.width / 2, this.canvas.height / 2);
    this.strokes = 1;
  }

  renderRecent(resolve) {
    const list = this.recent();
    const wrap = $("#sigRecent");
    wrap.hidden = !list.length;
    wrap.querySelector(".items").replaceChildren(...list.map((s, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sig-item";
      b.innerHTML = `<img src="${s.src}" alt="signature"><span class="x" title="Forget">×</span>`;
      b.addEventListener("click", (e) => {
        if (e.target.classList.contains("x")) {
          localStorage.setItem(KEY, JSON.stringify(this.recent().filter((_, k) => k !== i)));
          return this.renderRecent(resolve);
        }
        this.dlg.close("recent");
        resolve(s);
      });
      return b;
    }));
  }

  recent() { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } }

  /** @returns {Promise<{src, w, h} | null>} */
  open() {
    this.setMode(this.mode);
    return new Promise((resolve) => {
      this.renderRecent(resolve);
      const onClose = () => {
        this.dlg.removeEventListener("close", onClose);
        if (this.dlg.returnValue === "recent") return;
        if (this.dlg.returnValue !== "ok" || !this.strokes) return resolve(null);
        const sig = this.export();
        if (!sig) return resolve(null);
        const list = this.recent().filter((s) => s.src !== sig.src);
        list.unshift(sig);
        localStorage.setItem(KEY, JSON.stringify(list.slice(0, 4)));
        resolve(sig);
      };
      this.dlg.addEventListener("close", onClose);
      this.dlg.returnValue = "";
      this.dlg.showModal();
    });
  }

  /** Crop to the ink and return a transparent PNG. */
  export() {
    const { width, height } = this.canvas;
    const data = this.ctx.getImageData(0, 0, width, height).data;
    let x1 = width, y1 = height, x2 = -1, y2 = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 10) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
    }
    if (x2 < 0) return null;
    const pad = 6;
    x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad); x2 = Math.min(width - 1, x2 + pad); y2 = Math.min(height - 1, y2 + pad);
    const out = document.createElement("canvas");
    out.width = x2 - x1 + 1; out.height = y2 - y1 + 1;
    out.getContext("2d").drawImage(this.canvas, x1, y1, out.width, out.height, 0, 0, out.width, out.height);
    return { src: out.toDataURL("image/png"), w: out.width, h: out.height };
  }
}
