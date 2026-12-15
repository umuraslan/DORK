// Loads PDF.js core first (the viewer components read it from globalThis), then the viewer.
import * as pdfjsLib from "../node_modules/pdfjs-dist/build/pdf.mjs";

globalThis.pdfjsLib = pdfjsLib;
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../node_modules/pdfjs-dist/build/pdf.worker.mjs", import.meta.url).href;

export const viewerLib = await import("../node_modules/pdfjs-dist/web/pdf_viewer.mjs");
export const PDFJS_BASE = new URL("../node_modules/pdfjs-dist/", import.meta.url).href;
export { pdfjsLib };
