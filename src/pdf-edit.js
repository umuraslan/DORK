// Edit mode back end: writes edits into the PDF with pdf-lib.
// Everything here takes PDF bytes and returns new PDF bytes.
//
// Coordinates: edit objects live in "display space" — PDF points as the page is shown
// (its own /Rotate applied), origin bottom-left. Each page's matrix M (display → PDF user
// space, built from PDF.js) is applied with a `cm` operator, so drawings land exactly where
// they were placed, on rotated pages and pages with an offset MediaBox alike.
import { loadFont } from "./platform.js";
import { removeTextInBoxes } from "./pdf-text-remove.js";

// pdf-lib and fontkit are loaded as self-contained bundles by index.html (globals PDFLib, fontkit).
const {
  PDFDocument, StandardFonts, rgb, degrees, pushGraphicsState, popGraphicsState,
  concatTransformationMatrix, LineCapStyle,
} = globalThis.PDFLib;
const fontkit = globalThis.fontkit;

export const LINE_HEIGHT = 1.2; // em; the overlay editor uses the same value

export class EncryptedError extends Error {}

async function load(bytes) {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    doc.registerFontkit(fontkit);
    return doc;
  } catch (e) {
    if (/encrypt/i.test(e.message)) throw new EncryptedError("This PDF is encrypted; its pages cannot be edited.");
    throw e;
  }
}

const save = (doc) => doc.save({ useObjectStreams: false });

export function hexToRgb(hex) {
  const n = parseInt((hex || "#000000").slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

const STANDARD = {
  Arial: ["Helvetica", "HelveticaBold", "HelveticaOblique", "HelveticaBoldOblique"],
  "Times New Roman": ["TimesRoman", "TimesRomanBold", "TimesRomanItalic", "TimesRomanBoldItalic"],
  "Courier New": ["Courier", "CourierBold", "CourierOblique", "CourierBoldOblique"],
};

/** Embeds fonts once per document. Turkish & other non-Latin text needs a real (Unicode) font. */
class FontBox {
  constructor(doc) { this.doc = doc; this.cache = new Map(); }
  async get(family, bold, italic) {
    const key = `${family}|${bold}|${italic}`;
    if (!this.cache.has(key)) {
      this.cache.set(key, (async () => {
        const bytes = await loadFont(family, bold, italic);
        if (bytes) return this.doc.embedFont(bytes, { subset: true });
        // Browser version has no system fonts: fall back to the PDF base fonts (Latin-1 only).
        const list = STANDARD[family] || STANDARD.Arial;
        return this.doc.embedFont(StandardFonts[list[(bold ? 1 : 0) + (italic ? 2 : 0)]]);
      })());
    }
    return this.cache.get(key);
  }
}

function inDisplaySpace(page, M, draw) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...M));
  draw();
  page.pushOperators(popGraphicsState());
}

async function embedImage(doc, dataUrl) {
  const [head, b64] = dataUrl.split(",");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return /jpe?g/i.test(head) ? doc.embedJpg(bytes) : doc.embedPng(bytes);
}

/**
 * Bake edit objects into page content.
 * @param bytes     current PDF bytes (with annotations already saved into them)
 * @param objects   edit objects (see edit-mode.js)
 * @param pageInfo  { [pageNumber]: { M } } display→user matrices
 */
/** A line opened with "Edit text" but left exactly as it was. */
export const textState = (o) => JSON.stringify([o.text, o.font, o.size, o.bold, o.italic, o.color, o.rect.map((v) => Math.round(v * 100))]);
const unchanged = (o) => o.initial && o.initial === textState(o);

export async function flattenObjects(bytes, objects, pageInfo) {
  if (!objects.length) return bytes;
  const doc = await load(bytes);
  const fonts = new FontBox(doc);
  const pages = doc.getPages();

  // 1) take the original text of edited lines out of the page (before anything is drawn)
  const boxesByPage = new Map();
  for (const o of objects) {
    if (o.type !== "textedit" || !o.cover || unchanged(o)) continue;
    const M = pageInfo[o.page]?.M;
    if (!M) continue;
    const [x1, y1, x2, y2] = o.cover;
    const corners = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
    if (!boxesByPage.has(o.page)) boxesByPage.set(o.page, []);
    boxesByPage.get(o.page).push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  }
  for (const [n, boxes] of boxesByPage) {
    try { removeTextInBoxes(pages[n - 1], boxes); }
    catch (e) { console.warn("could not remove original text on page", n, e); } // the cover still hides it
  }

  // 2) draw the objects
  for (const o of objects) {
    if (o.type === "textedit" && unchanged(o)) continue;
    const page = pages[o.page - 1];
    const M = pageInfo[o.page]?.M;
    if (!page || !M) continue;
    const [x1, y1, x2, y2] = o.rect;
    const w = x2 - x1, h = y2 - y1;
    const opacity = o.opacity ?? 1;

    if (o.type === "text" || o.type === "textedit") {
      const font = await fonts.get(o.font, o.bold, o.italic);
      const color = hexToRgb(o.color);
      const lines = String(o.text ?? "").split("\n");
      inDisplaySpace(page, M, () => {
        if (o.type === "textedit" && o.cover) {
          const [cx1, cy1, cx2, cy2] = o.cover;
          page.drawRectangle({ x: cx1, y: cy1, width: cx2 - cx1, height: cy2 - cy1, color: hexToRgb(o.coverColor || "#ffffff") });
        }
        lines.forEach((line, i) => {
          if (!line) return;
          const baseline = y2 - o.baseline * o.size - i * LINE_HEIGHT * o.size;
          page.drawText(line, { x: x1, y: baseline, size: o.size, font, color, opacity });
        });
      });
    } else if (o.type === "image") {
      const img = await embedImage(doc, o.src);
      inDisplaySpace(page, M, () => page.drawImage(img, { x: x1, y: y1, width: w, height: h, opacity }));
    } else if (o.type === "rect" || o.type === "whiteout") {
      const fill = o.type === "whiteout" ? o.fill || "#ffffff" : o.fill;
      inDisplaySpace(page, M, () => page.drawRectangle({
        x: x1, y: y1, width: w, height: h,
        color: fill ? hexToRgb(fill) : undefined, opacity: fill ? opacity : undefined,
        borderColor: o.type === "rect" && o.stroke ? hexToRgb(o.stroke) : undefined,
        borderWidth: o.type === "rect" && o.stroke ? o.width : 0, borderOpacity: opacity,
      }));
    } else if (o.type === "ellipse") {
      inDisplaySpace(page, M, () => page.drawEllipse({
        x: x1 + w / 2, y: y1 + h / 2, xScale: w / 2, yScale: h / 2,
        color: o.fill ? hexToRgb(o.fill) : undefined, opacity: o.fill ? opacity : undefined,
        borderColor: o.stroke ? hexToRgb(o.stroke) : undefined, borderWidth: o.stroke ? o.width : 0, borderOpacity: opacity,
      }));
    } else if (o.type === "line" || o.type === "arrow") {
      const [ax, ay, bx, by] = o.pts;
      const color = hexToRgb(o.stroke);
      inDisplaySpace(page, M, () => {
        let ex = bx, ey = by;
        if (o.type === "arrow") {
          const len = Math.hypot(bx - ax, by - ay) || 1;
          const head = Math.min(len * 0.6, Math.max(8, o.width * 4));
          const ux = (bx - ax) / len, uy = (by - ay) / len;
          ex = bx - ux * head * 0.8; ey = by - uy * head * 0.8; // stop the shaft inside the head
          const lx = bx - ux * head - uy * head * 0.45, ly = by - uy * head + ux * head * 0.45;
          const rx = bx - ux * head + uy * head * 0.45, ry = by - uy * head - ux * head * 0.45;
          page.drawSvgPath(`M ${bx} ${-by} L ${lx} ${-ly} L ${rx} ${-ry} Z`, { x: 0, y: 0, color, opacity, borderWidth: 0 });
        }
        page.drawLine({ start: { x: ax, y: ay }, end: { x: ex, y: ey }, thickness: o.width, color, opacity, lineCap: LineCapStyle.Round });
      });
    }
  }
  return save(doc);
}

// ---------------- Page operations ----------------

export async function rotatePages(bytes, indices, delta) {
  const doc = await load(bytes);
  for (const i of indices) {
    const p = doc.getPage(i);
    p.setRotation(degrees((((p.getRotation().angle + delta) % 360) + 360) % 360));
  }
  return save(doc);
}

export async function deletePages(bytes, indices) {
  const doc = await load(bytes);
  if (indices.length >= doc.getPageCount()) throw new Error("A PDF needs at least one page.");
  [...indices].sort((a, b) => b - a).forEach((i) => doc.removePage(i));
  return save(doc);
}

/** order: new order as a list of old page indices, e.g. [2, 0, 1]. */
export async function reorderPages(bytes, order) {
  const doc = await load(bytes);
  const pages = doc.getPages();
  for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i);
  for (const i of order) doc.addPage(pages[i]);
  return save(doc);
}

export async function duplicatePages(bytes, indices) {
  const doc = await load(bytes);
  for (const i of [...indices].sort((a, b) => b - a)) {
    const [copy] = await doc.copyPages(doc, [i]);
    doc.insertPage(i + 1, copy);
  }
  return save(doc);
}

export async function insertBlankPage(bytes, at) {
  const doc = await load(bytes);
  const ref = doc.getPage(Math.min(Math.max(at - 1, 0), doc.getPageCount() - 1));
  const { width, height } = ref.getSize();
  doc.insertPage(at, [width, height]);
  return save(doc);
}

export async function insertPdf(bytes, at, otherBytes) {
  const doc = await load(bytes);
  const src = await load(otherBytes);
  const copies = await doc.copyPages(src, src.getPageIndices());
  copies.forEach((p, k) => doc.insertPage(at + k, p));
  return save(doc);
}

/** A new PDF holding only the given pages (for "Extract"). */
export async function pageCount(bytes) {
  return (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount();
}

export async function extractPages(bytes, indices) {
  const src = await load(bytes);
  const out = await PDFDocument.create();
  const copies = await out.copyPages(src, indices);
  copies.forEach((p) => out.addPage(p));
  return out.save();
}

/** rect: display-space rectangle on the page it was drawn on; applied to `pageNumbers`. */
export async function cropPages(bytes, pageNumbers, rect, pageInfo, sourcePage) {
  const doc = await load(bytes);
  const M = pageInfo[sourcePage].M;
  const pts = [[rect[0], rect[1]], [rect[2], rect[3]], [rect[0], rect[3]], [rect[2], rect[1]]]
    .map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [ux, uy] = [Math.min(...xs), Math.min(...ys)];
  const [uw, uh] = [Math.max(...xs) - ux, Math.max(...ys) - uy];
  for (const n of pageNumbers) doc.getPage(n - 1).setCropBox(ux, uy, uw, uh);
  return save(doc);
}

/** Text stamped across every page (diagonal watermark). */
export async function addWatermark(bytes, opts, pageInfo) {
  const doc = await load(bytes);
  const fonts = new FontBox(doc);
  const font = await fonts.get(opts.font || "Arial", true, false);
  doc.getPages().forEach((page, i) => {
    const info = pageInfo[i + 1];
    if (!info) return;
    const { M, width: W, height: H } = info;
    const size = opts.size;
    const tw = font.widthOfTextAtSize(opts.text, size);
    const rad = (opts.angle * Math.PI) / 180;
    // centre the text box on the page, rotating around its centre
    const cx = W / 2, cy = H / 2;
    const x = cx - (Math.cos(rad) * tw) / 2 + (Math.sin(rad) * size * 0.35);
    const y = cy - (Math.sin(rad) * tw) / 2 - (Math.cos(rad) * size * 0.35);
    inDisplaySpace(page, M, () => page.drawText(opts.text, {
      x, y, size, font, color: hexToRgb(opts.color), opacity: opts.opacity, rotate: degrees(opts.angle),
    }));
  });
  return save(doc);
}

/** Header / footer text such as "Page {n} of {total}" at a chosen position. */
export async function addHeaderFooter(bytes, opts, pageInfo) {
  const doc = await load(bytes);
  const fonts = new FontBox(doc);
  const font = await fonts.get(opts.font || "Arial", false, false);
  const total = doc.getPageCount();
  const date = new Date().toLocaleDateString();
  doc.getPages().forEach((page, i) => {
    const n = i + 1;
    if (n < opts.from) return;
    const info = pageInfo[n];
    if (!info) return;
    const { M, width: W, height: H } = info;
    const text = opts.text
      .replaceAll("{n}", String(n - opts.from + opts.start))
      .replaceAll("{total}", String(total - opts.from + opts.start))
      .replaceAll("{date}", date)
      .replaceAll("{file}", opts.fileName || "");
    const tw = font.widthOfTextAtSize(text, opts.size);
    const [v, hpos] = opts.position.split("-"); // e.g. "bottom-center"
    const x = hpos === "left" ? opts.margin : hpos === "right" ? W - opts.margin - tw : (W - tw) / 2;
    const y = v === "top" ? H - opts.margin - opts.size * 0.8 : opts.margin;
    inDisplaySpace(page, M, () => page.drawText(text, { x, y, size: opts.size, font, color: hexToRgb(opts.color) }));
  });
  return save(doc);
}
