// Dork — the narrow bridge between the sandboxed page and the main process.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("folio", {
  isDesktop: true,
  openDialog: () => ipcRenderer.invoke("open-dialog"),
  readFile: (p) => ipcRenderer.invoke("read-file", p),
  saveDialog: (defaultPath) => ipcRenderer.invoke("save-dialog", defaultPath),
  writeFile: (p, data) => ipcRenderer.invoke("write-file", p, data),
  fileStat: (p) => ipcRenderer.invoke("file-stat", p),
  askUnsaved: (name) => ipcRenderer.invoke("ask-unsaved", name),
  showInFolder: (p) => ipcRenderer.invoke("show-in-folder", p),
  confirmClose: () => ipcRenderer.invoke("confirm-close"),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || null; } catch { return null; } },
  loadFont: (family, bold, italic) => ipcRenderer.invoke("load-font", family, bold, italic),
  askLocked: (info) => ipcRenderer.invoke("ask-locked", info),
  log: (msg) => ipcRenderer.invoke("log", msg),
  rendererReady: () => ipcRenderer.invoke("renderer-ready"),
  onOpenPaths: (cb) => ipcRenderer.on("open-paths", (_e, paths) => cb(paths)),
  onMenu: (cb) => ipcRenderer.on("menu", (_e, cmd) => cb(cmd)),
});
