// Removes the original text of edited lines from a page's content stream, so that
// "Edit text" really replaces text (search, copy and screen readers see only the new text)
// instead of just painting over it.
//
// The content stream is tokenised and interpreted far enough to know where every text-showing
// operator (Tj, TJ, ', ") starts and ends on the page. Operators that lie completely inside one
// of the given boxes are replaced by an invisible move of the same width, so text that follows
// on the same line keeps its position. Anything we cannot measure with confidence is left alone
// (the white cover drawn on top still hides it).

const L = () => globalThis.PDFLib;

// ---------- matrices (PDF row-vector convention) ----------
const mul = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const pt = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const I = [1, 0, 0, 1, 0, 0];

// ---------- tokenizer ----------
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set("()<>[]{}/%".split("").map((c) => c.charCodeAt(0)));

/** Parse a content stream (latin1 string) into operations with their source ranges. */
export function parseContent(src) {
  const ops = [];
  let i = 0;
  const n = src.length;
  let operands = [];
  let opStart = -1;
  const stack = []; // open arrays / dicts

  const push = (v, start) => {
    if (stack.length) stack.at(-1).items.push(v);
    else { if (opStart < 0) opStart = start; operands.push(v); }
  };

  while (i < n) {
    const c = src.charCodeAt(i);
    if (WS.has(c)) { i++; continue; }
    const start = i;
    if (c === 37) { // % comment
      while (i < n && src[i] !== "\n" && src[i] !== "\r") i++;
      continue;
    }
    if (c === 40) { // ( literal string
      let depth = 1, out = "";
      i++;
      while (i < n && depth) {
        const ch = src[i];
        if (ch === "\\") {
          const nx = src[i + 1];
          const map = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
          if (nx in map) { out += map[nx]; i += 2; }
          else if (/[0-7]/.test(nx)) {
            let oct = "";
            i++;
            while (oct.length < 3 && /[0-7]/.test(src[i])) oct += src[i++];
            out += String.fromCharCode(parseInt(oct, 8) & 255);
          } else if (nx === "\r") { i += src[i + 2] === "\n" ? 3 : 2; }
          else if (nx === "\n") { i += 2; }
          else { i++; }
          continue;
        }
        if (ch === "(") depth++;
        else if (ch === ")") { depth--; if (!depth) { i++; break; } }
        out += ch;
        i++;
      }
      push({ t: "str", v: out }, start);
      continue;
    }
    if (c === 60) { // < hex string or << dict
      if (src[i + 1] === "<") { i += 2; stack.push({ t: "dict", items: [], start }); continue; }
      const end = src.indexOf(">", i);
      if (end < 0) throw new Error("bad hex string");
      let hex = src.slice(i + 1, end).replace(/[^0-9a-fA-F]/g, "");
      if (hex.length % 2) hex += "0";
      let out = "";
      for (let k = 0; k < hex.length; k += 2) out += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
      i = end + 1;
      push({ t: "str", v: out }, start);
      continue;
    }
    if (c === 62) { // >>
      if (src[i + 1] !== ">") throw new Error("unexpected >");
      i += 2;
      const d = stack.pop();
      if (!d || d.t !== "dict") throw new Error("unbalanced dict");
      push({ t: "dict", v: d.items }, d.start);
      continue;
    }
    if (c === 91) { i++; stack.push({ t: "arr", items: [], start }); continue; }
    if (c === 93) {
      i++;
      const a = stack.pop();
      if (!a || a.t !== "arr") throw new Error("unbalanced array");
      push({ t: "arr", v: a.items }, a.start);
      continue;
    }
    if (c === 123 || c === 125) { i++; continue; } // { } (PostScript functions; not in page content)
    if (c === 47) { // /Name
      i++;
      while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
      push({ t: "name", v: src.slice(start + 1, i) }, start);
      continue;
    }
    // number or operator
    while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
    const word = src.slice(start, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) { push({ t: "num", v: parseFloat(word) }, start); continue; }
    if (word === "true" || word === "false" || word === "null") { push({ t: "kw", v: word }, start); continue; }
    if (stack.length) throw new Error(`operator ${word} inside array`);
    if (word === "BI") {
      // inline image: skip to "EI" that follows the binary data
      const id = src.indexOf("ID", i);
      if (id < 0) throw new Error("bad inline image");
      let k = id + 3;
      const re = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
      re.lastIndex = k;
      const m = re.exec(src);
      if (!m) throw new Error("bad inline image");
      i = m.index + 3;
      ops.push({ op: "BI", args: [], start: opStart < 0 ? start : opStart, end: i });
      operands = []; opStart = -1;
      continue;
    }
    ops.push({ op: word, args: operands, start: opStart < 0 ? start : opStart, end: i });
    operands = [];
    opStart = -1;
  }
  return ops;
}

// ---------- fonts ----------
function num(obj) {
  const { PDFNumber } = L();
  return obj instanceof PDFNumber ? obj.asNumber() : undefined;
}

/** Width metrics of a font resource, or null when they can't be determined reliably. */
function fontMetrics(fontDict) {
  const { PDFName, PDFArray, PDFDict } = L();
  if (!(fontDict instanceof PDFDict)) return null;
  const get = (d, k) => d.lookup(PDFName.of(k));
  const subtype = get(fontDict, "Subtype")?.asString?.() || "";
  if (subtype === "/Type0") {
    const enc = get(fontDict, "Encoding");
    const encName = enc instanceof PDFName ? enc.asString() : "";
    // Identity-H/V and the other common CMaps used by Word, Chrome, LaTeX… are two bytes per code
    if (encName && !/^\/Identity-[HV]$/.test(encName) && !/UCS2|UTF16/.test(encName)) return null;
    if (!encName) return null; // embedded CMap stream: code lengths unknown
    const desc = get(fontDict, "DescendantFonts");
    const cid = desc instanceof PDFArray ? desc.lookup(0, PDFDict) : null;
    if (!cid) return null;
    const dw = num(get(cid, "DW")) ?? 1000;
    const widths = new Map();
    const W = get(cid, "W");
    if (W instanceof PDFArray) {
      for (let k = 0; k < W.size();) {
        const first = num(W.lookup(k));
        const next = W.lookup(k + 1);
        if (next instanceof PDFArray) {
          for (let j = 0; j < next.size(); j++) widths.set(first + j, num(next.lookup(j)) ?? dw);
          k += 2;
        } else {
          const last = num(next), w = num(W.lookup(k + 2));
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, w);
          k += 3;
        }
      }
    }
    return { bytes: 2, scale: 0.001, width: (code) => widths.get(code) ?? dw, spaceCode: -1 };
  }
  const first = num(get(fontDict, "FirstChar"));
  const W = get(fontDict, "Widths");
  if (first === undefined || !(W instanceof PDFArray)) return null; // standard 14 without widths
  const widths = [];
  for (let k = 0; k < W.size(); k++) widths.push(num(W.lookup(k)) ?? 0);
  const missing = num(get(fontDict, "FontDescriptor")?.lookup?.(PDFName.of("MissingWidth"))) ?? 0;
  let scale = 0.001;
  if (subtype === "/Type3") {
    const fm = get(fontDict, "FontMatrix");
    scale = fm instanceof PDFArray ? num(fm.lookup(0)) ?? 0.001 : 0.001;
  }
  return { bytes: 1, scale, width: (code) => widths[code - first] ?? missing, spaceCode: 32 };
}

// ---------- interpreter ----------
/**
 * @param {import('pdf-lib').PDFPage} page
 * @param {Array<[number,number,number,number]>} boxes  user-space rectangles [x1,y1,x2,y2]
 * @returns {number} how many text operators were removed
 */
export function removeTextInBoxes(page, boxes) {
  const { PDFName, PDFArray, PDFDict, PDFRawStream, PDFRef, decodePDFRawStream } = L();
  if (!boxes.length) return 0;
  const node = page.node;
  const ctx = page.doc.context;
  const contents = node.Contents();
  if (!contents) return 0;
  const streams = contents instanceof PDFArray
    ? Array.from({ length: contents.size() }, (_, k) => contents.lookup(k))
    : [contents];
  let src = "";
  for (const s of streams) {
    if (!(s instanceof PDFRawStream)) {
      if (s?.getContentsString) { src += s.getContentsString() + "\n"; continue; }
      return 0;
    }
    let bytes;
    try { bytes = decodePDFRawStream(s).decode(); } catch { return 0; } // unknown filter
    let chunk = "";
    for (let k = 0; k < bytes.length; k += 8192) chunk += String.fromCharCode.apply(null, bytes.subarray(k, k + 8192));
    src += chunk + "\n";
  }

  let ops;
  try { ops = parseContent(src); } catch { return 0; }

  const resources = node.Resources();
  const fontRes = resources?.lookup(PDFName.of("Font"));
  const metricsCache = new Map();
  const metrics = (name) => {
    if (!metricsCache.has(name)) {
      let m = null;
      try { m = fontRes instanceof PDFDict ? fontMetrics(fontRes.lookup(PDFName.of(name))) : null; } catch { m = null; }
      metricsCache.set(name, m);
    }
    return metricsCache.get(name);
  };

  let gs = { ctm: I, Tc: 0, Tw: 0, Th: 1, TL: 0, font: null, Tfs: 0, Ts: 0 };
  const gstack = [];
  let Tm = I, Tlm = I;
  const edits = []; // { start, end, text }

  const advanceOf = (str, m) => {
    // horizontal displacement in unscaled text space (before Th), see PDF 32000 9.4.4
    let tx = 0;
    for (let k = 0; k + m.bytes <= str.length; k += m.bytes) {
      const code = m.bytes === 2 ? (str.charCodeAt(k) << 8) | str.charCodeAt(k + 1) : str.charCodeAt(k);
      tx += m.width(code) * m.scale * gs.Tfs + gs.Tc + (code === m.spaceCode ? gs.Tw : 0);
    }
    return tx;
  };
  const inside = (p, b, tol) => p[0] >= b[0] - tol && p[0] <= b[2] + tol && p[1] >= b[1] - tol && p[1] <= b[3] + tol;

  /** Run one show operation; returns the replacement text when it should disappear. */
  const show = (parts) => {
    const m = gs.font && metrics(gs.font);
    const startTm = Tm;
    let total = 0; // text-space advance including Th
    for (const p of parts) {
      if (typeof p === "number") total += (-p / 1000) * gs.Tfs * gs.Th;
      else if (m) total += advanceOf(p, m) * gs.Th;
    }
    Tm = mul([1, 0, 0, 1, total, 0], Tm);
    if (!m || !gs.Tfs || !gs.Th) return null;
    const full = mul(startTm, gs.ctm);
    const a = pt(full, 0, gs.Ts);
    const b = pt(mul(Tm, gs.ctm), 0, gs.Ts);
    const sizeUser = Math.abs(gs.Tfs) * Math.hypot(full[2], full[3]);
    const tol = Math.max(1.5, sizeUser * 0.3);
    if (!boxes.some((box) => inside(a, box, tol) && inside(b, box, tol))) return null;
    const adj = (-total * 1000) / (gs.Tfs * gs.Th);
    return `[${+adj.toFixed(3)}] TJ`;
  };

  for (const o of ops) {
    const a = o.args;
    const nums = () => a.map((x) => x.v);
    switch (o.op) {
      case "q": gstack.push(gs); gs = { ...gs }; break;
      case "Q": if (gstack.length) gs = gstack.pop(); break;
      case "cm": if (a.length === 6) gs = { ...gs, ctm: mul(nums(), gs.ctm) }; break;
      case "BT": Tm = Tlm = I; break;
      case "Tc": gs = { ...gs, Tc: a[0]?.v ?? 0 }; break;
      case "Tw": gs = { ...gs, Tw: a[0]?.v ?? 0 }; break;
      case "Tz": gs = { ...gs, Th: (a[0]?.v ?? 100) / 100 }; break;
      case "TL": gs = { ...gs, TL: a[0]?.v ?? 0 }; break;
      case "Ts": gs = { ...gs, Ts: a[0]?.v ?? 0 }; break;
      case "Tf": gs = { ...gs, font: a[0]?.v ?? null, Tfs: a[1]?.v ?? 0 }; break;
      case "Td": Tlm = mul([1, 0, 0, 1, a[0]?.v ?? 0, a[1]?.v ?? 0], Tlm); Tm = Tlm; break;
      case "TD": gs = { ...gs, TL: -(a[1]?.v ?? 0) }; Tlm = mul([1, 0, 0, 1, a[0]?.v ?? 0, a[1]?.v ?? 0], Tlm); Tm = Tlm; break;
      case "Tm": if (a.length === 6) { Tlm = Tm = nums(); } break;
      case "T*": Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm; break;
      case "Tj": {
        const r = a[0]?.t === "str" ? show([a[0].v]) : null;
        if (r) edits.push({ start: o.start, end: o.end, text: r });
        break;
      }
      case "TJ": {
        if (a[0]?.t !== "arr") break;
        const r = show(a[0].v.map((x) => (x.t === "num" ? x.v : x.t === "str" ? x.v : 0)));
        if (r) edits.push({ start: o.start, end: o.end, text: r });
        break;
      }
      case "'": {
        Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm;
        const r = a[0]?.t === "str" ? show([a[0].v]) : null;
        if (r) edits.push({ start: o.start, end: o.end, text: `T* ${r}` });
        break;
      }
      case '"': {
        const [aw, ac, s] = a;
        gs = { ...gs, Tw: aw?.v ?? 0, Tc: ac?.v ?? 0 };
        Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm;
        const r = s?.t === "str" ? show([s.v]) : null;
        if (r) edits.push({ start: o.start, end: o.end, text: `${aw?.v ?? 0} Tw ${ac?.v ?? 0} Tc T* ${r}` });
        break;
      }
    }
  }
  if (!edits.length) return 0;

  let out = "";
  let pos = 0;
  for (const e of edits) { out += src.slice(pos, e.start) + e.text; pos = e.end; }
  out += src.slice(pos);
  const bytes = new Uint8Array(out.length);
  for (let k = 0; k < out.length; k++) bytes[k] = out.charCodeAt(k) & 255;
  const stream = ctx.flateStream(bytes);
  node.set(PDFName.of("Contents"), ctx.register(stream));
  void PDFRef;
  return edits.length;
}
