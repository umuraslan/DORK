// Platform layer: the same API on desktop (Electron) and in a plain browser.
const native = window.folio;
export const isDesktop = !!native?.isDesktop;

/** @returns {Promise<Array<{name:string, path:string|null, data:Uint8Array}>>} */
export async function pickFiles() {
  if (isDesktop) {
    const paths = await native.openDialog();
    return Promise.all(paths.map(readPath));
  }
  const input = document.getElementById("fileInput");
  input.value = "";
  const files = await new Promise((resolve) => {
    input.onchange = () => resolve([...input.files]);
    input.oncancel = () => resolve([]);
    input.click();
  });
  return Promise.all(files.map(fromFile));
}

export async function readPath(path) {
  const data = await native.readFile(path);
  return { name: path.split(/[\\/]/).pop(), path, data };
}

export async function fromFile(file) {
  const path = isDesktop ? native.pathForFile(file) : null;
  return { name: file.name, path, data: new Uint8Array(await file.arrayBuffer()) };
}

/** Write bytes. Returns the path written (desktop), true (browser), or null if cancelled. */
export async function saveBytes(data, { path, name, saveAs }) {
  if (isDesktop) {
    let target = path;
    if (saveAs || !target) target = await native.saveDialog(path || name);
    if (!target) return null;
    const r = await native.writeFile(target, data);
    if (!r?.ok) throw Object.assign(new Error(r?.message || "write failed"), { code: r?.code, holder: r?.holder, target });
    return target;
  }
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: name, types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }],
      });
      const w = await handle.createWritable();
      await w.write(data);
      await w.close();
      return true;
    } catch (e) {
      if (e.name === "AbortError") return null;
    }
  }
  const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}

/** "save" | "discard" | "cancel" */
export async function askUnsaved(name) {
  if (isDesktop) return native.askUnsaved(name);
  return confirm(`“${name}” has unsaved annotations.\n\nClose it anyway and lose them?`) ? "discard" : "cancel";
}

export const fileStat = (p) => (isDesktop && p ? native.fileStat(p) : Promise.resolve(null));
export const onOpenPaths = (cb) => {
  if (!isDesktop) return;
  native.onOpenPaths(cb);
  native.rendererReady().then((paths) => paths.length && cb(paths)); // files given at launch
};
export const onMenu = (cb) => isDesktop && native.onMenu(cb);
/** System font bytes for edit mode (desktop only). */
export const loadFont = (family, bold, italic) => (isDesktop ? native.loadFont(family, bold, italic) : Promise.resolve(null));

/** "retry" | "saveas" | "cancel" */
export const askLocked = (info) => (isDesktop ? native.askLocked(info) : Promise.resolve("cancel"));
export const log = (msg) => { if (isDesktop) native.log(msg); else console.warn(msg); };
export const confirmClose = () => isDesktop && native.confirmClose();
