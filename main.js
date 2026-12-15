// Dork (Document Organizer & Reading Kit) — Electron main process
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } = require("electron");
const { execFile } = require("child_process");
const path = require("path");
const fs = require("fs/promises");
const fsSync = require("fs");

// The app used to be called Folio: carry its settings, recent files and log over once.
(() => {
  try {
    const appData = app.getPath("appData");
    const current = app.getPath("userData");
    const old = path.join(appData, "Folio");
    // Electron creates the new folder (crash reports) before this runs, so look for the saved settings
    const settings = "Local Storage";
    if (current !== path.join(appData, "Dork") || !fsSync.existsSync(path.join(old, settings))
        || fsSync.existsSync(path.join(current, settings))) return;
    fsSync.mkdirSync(current, { recursive: true });
    for (const name of fsSync.readdirSync(old)) {
      const from = path.join(old, name), to = path.join(current, name);
      if (fsSync.existsSync(to)) continue;
      try { fsSync.renameSync(from, to); } catch { try { fsSync.cpSync(from, to, { recursive: true }); } catch {} }
    }
    try { fsSync.rmdirSync(old); } catch { /* not empty: something could not be moved */ }
  } catch { /* start with fresh settings */ }
})();

const ROOT = __dirname;
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif",
  ".json": "application/json", ".wasm": "application/wasm", ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream", ".ttf": "font/ttf", ".map": "application/json",
};

// A privileged custom scheme so ES modules + module workers load with correct MIME types.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let mainWindow = null;
let pendingFiles = [];
let rendererReady = false;

function pdfArgs(argv) {
  return argv.slice(app.isPackaged ? 1 : 2)
    .filter((a) => !a.startsWith("-") && a.toLowerCase().endsWith(".pdf"))
    .map((a) => path.resolve(a));
}

function sendFiles(paths) {
  if (!paths.length) return;
  if (mainWindow && rendererReady) {
    mainWindow.webContents.send("open-paths", paths);
  } else {
    pendingFiles.push(...paths);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360, height: 900, minWidth: 720, minHeight: 480,
    title: "Dork",
    icon: path.join(ROOT, "build", process.platform === "win32" ? "icon.ico" : "icon.png"),
    backgroundColor: "#1f2329",
    webPreferences: {
      preload: path.join(ROOT, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadURL("app://folio/src/index.html");

  // The page asks for queued files once its listeners exist (see "renderer-ready").
  mainWindow.webContents.on("did-start-loading", () => { rendererReady = false; });

  // External links in PDFs open in the system browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("app://")) {
      e.preventDefault();
      if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    }
  });

  // Let the renderer veto closing when there are unsaved changes.
  let forceClose = false;
  mainWindow.on("close", (e) => {
    if (forceClose) return;
    e.preventDefault();
    mainWindow.webContents.send("menu", "app-close-request");
  });
  ipcMain.removeHandler("confirm-close");
  ipcMain.handle("confirm-close", () => { forceClose = true; mainWindow.close(); });
  mainWindow.on("closed", () => { mainWindow = null; });
}

function buildMenu() {
  const send = (cmd) => () => mainWindow?.webContents.send("menu", cmd);
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "&File",
      submenu: [
        { label: "Open…", accelerator: "CmdOrCtrl+O", click: send("open") },
        { label: "Save", accelerator: "CmdOrCtrl+S", click: send("save") },
        { label: "Save As…", accelerator: "CmdOrCtrl+Shift+S", click: send("save-as") },
        { type: "separator" },
        { label: "Print…", accelerator: "CmdOrCtrl+P", click: send("print") },
        { label: "Document Properties…", accelerator: "CmdOrCtrl+D", click: send("properties") },
        { type: "separator" },
        { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: send("close-tab") },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "&Edit",
      submenu: [
        { label: "Undo", accelerator: "CmdOrCtrl+Z", click: send("undo") },
        { label: "Redo", accelerator: "CmdOrCtrl+Shift+Z", click: send("redo") },
        { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" },
        { label: "Select All", accelerator: "CmdOrCtrl+A", click: send("select-all") },
        { type: "separator" },
        { label: "Find…", accelerator: "CmdOrCtrl+F", click: send("find") },
        { type: "separator" },
        { label: "Preferences…", accelerator: "CmdOrCtrl+,", click: send("settings") },
      ],
    },
    {
      label: "&View",
      submenu: [
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", click: send("zoom-in") },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: send("zoom-out") },
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: send("zoom-reset") },
        { label: "Fit Width", accelerator: "CmdOrCtrl+2", click: send("fit-width") },
        { label: "Fit Page", accelerator: "CmdOrCtrl+1", click: send("fit-page") },
        { type: "separator" },
        { label: "Rotate Clockwise", accelerator: "CmdOrCtrl+]", click: send("rotate-cw") },
        { label: "Rotate Counterclockwise", accelerator: "CmdOrCtrl+[", click: send("rotate-ccw") },
        { type: "separator" },
        { label: "Toggle Sidebar", accelerator: "F4", click: send("toggle-sidebar") },
        { label: "Presentation Mode", accelerator: "F5", click: send("presentation") },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "&Help",
      submenu: [{ label: "Keyboard Shortcuts", accelerator: "F1", click: send("shortcuts") }],
    },
  ];
  // Shortcuts are handled in the page (so PDF.js editors get their keys); the menu only displays them.
  const passThrough = (items) => items.forEach((it) => {
    if (it.submenu && Array.isArray(it.submenu)) passThrough(it.submenu);
    if (it.click && it.accelerator) it.registerAccelerator = false;
  });
  passThrough(template);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC: file access lives in the main process only ----
ipcMain.handle("open-dialog", async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "PDF documents", extensions: ["pdf"] }, { name: "All files", extensions: ["*"] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle("read-file", async (_e, p) => {
  const buf = await fs.readFile(p);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

ipcMain.handle("save-dialog", async (_e, defaultPath) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    defaultPath, filters: [{ name: "PDF documents", extensions: ["pdf"] }],
  });
  return r.canceled ? null : r.filePath;
});

// ---- Saving ----
// Write next to the target, then swap it in: a failed save never truncates the original.
// Windows often holds files briefly (OneDrive sync, antivirus scan, preview pane), so
// "busy / permission" errors are retried for a few seconds before giving up.
const LOCK_CODES = new Set(["EBUSY", "EPERM", "EACCES", "UNKNOWN"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function logLine(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFile(path.join(app.getPath("userData"), "dork.log"), line).catch(() => {});
}

// Which program has this file open? Windows exposes no simple API for that, so look for a
// window (other than ours) whose title contains the file name — e.g. "x.pdf - Adobe Acrobat Reader".
function findHolder(file) {
  if (process.platform !== "win32") return Promise.resolve(null);
  const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
    "$p = Get-Process | Where-Object { $_.ProcessName -notin @('Dork','Folio') -and $_.MainWindowTitle -and $_.MainWindowTitle.Contains($env:FOLIO_NAME) } | Select-Object -First 1; " +
    "if ($p) { if ($p.Description) { $p.Description } else { $p.ProcessName } }";
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, FOLIO_NAME: path.basename(file) }, timeout: 6000, windowsHide: true,
    }, (err, out) => resolve(err ? null : String(out).trim() || null));
  });
}

async function safeWrite(target, buf) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.dork-${process.pid}.tmp`);
  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await fs.writeFile(tmp, buf);
      try {
        await fs.rename(tmp, target);
      } catch (e) {
        // Some programs allow writing but not replacing; fall back to overwriting in place.
        if (!LOCK_CODES.has(e.code)) throw e;
        await fs.copyFile(tmp, target);
        await fs.unlink(tmp).catch(() => {});
      }
      if (attempt) logLine(`saved ${target} after ${attempt + 1} attempts`);
      return;
    } catch (e) {
      lastErr = e;
      await fs.unlink(tmp).catch(() => {});
      logLine(`write attempt ${attempt + 1} failed for ${target}: ${e.code || ""} ${e.message}`);
      if (!LOCK_CODES.has(e.code)) break;
      if (attempt === 0) {
        // Held open by another program (e.g. Acrobat)? Waiting won't help — report it now.
        e.holder = await findHolder(target);
        if (e.holder) { logLine(`${target} is held open by ${e.holder}`); break; }
      }
      await sleep(250 * (attempt + 1)); // otherwise (OneDrive sync, virus scan) wait up to ~7 s
    }
  }
  throw lastErr;
}

ipcMain.handle("write-file", async (_e, p, data) => {
  try {
    await safeWrite(p, Buffer.from(data));
    return { ok: true };
  } catch (e) {
    return { ok: false, code: e.code || "ERROR", message: e.message, holder: e.holder || null };
  }
});

// The file could not be written: let the user fix it and retry, or save elsewhere.
ipcMain.handle("ask-locked", async (_e, { name, holder, code, locked }) => {
  const r = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Dork",
    buttons: ["Retry", "Save As…", "Cancel"], defaultId: 0, cancelId: 2, noLink: true,
    message: holder ? `“${name}” is open in ${holder}` : locked ? `“${name}” is in use by another program` : `“${name}” could not be saved`,
    detail: holder
      ? `${holder} keeps the file locked, so Dork cannot write to it.\n\nClose the file in ${holder}, then click Retry — or save your changes as a new file.`
      : locked
        ? "Windows reports the file as busy. This happens when another program has it open, or while OneDrive is syncing it.\n\nClose other programs using it and click Retry — or save your changes as a new file."
        : `Windows refused to write the file (${code}).\n\nYou can retry, or save your changes as a new file.`,
  });
  return ["retry", "saveas", "cancel"][r.response];
});

// ---- Fonts for edit mode: real system fonts, so Turkish (ğüşıöç İ) and all Unicode text embed correctly ----
const FONT_FILES = {
  win32: {
    Arial: ["arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf"],
    "Times New Roman": ["times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"],
    "Courier New": ["cour.ttf", "courbd.ttf", "couri.ttf", "courbi.ttf"],
    Calibri: ["calibri.ttf", "calibrib.ttf", "calibrii.ttf", "calibriz.ttf"],
    Verdana: ["verdana.ttf", "verdanab.ttf", "verdanai.ttf", "verdanaz.ttf"],
    Georgia: ["georgia.ttf", "georgiab.ttf", "georgiai.ttf", "georgiaz.ttf"],
    "Segoe Script": ["segoesc.ttf", "segoescb.ttf", "segoesc.ttf", "segoescb.ttf"],
  },
  linux: {
    Arial: ["liberation/LiberationSans-Regular.ttf", "liberation/LiberationSans-Bold.ttf", "liberation/LiberationSans-Italic.ttf", "liberation/LiberationSans-BoldItalic.ttf"],
    "Times New Roman": ["liberation/LiberationSerif-Regular.ttf", "liberation/LiberationSerif-Bold.ttf", "liberation/LiberationSerif-Italic.ttf", "liberation/LiberationSerif-BoldItalic.ttf"],
    "Courier New": ["liberation/LiberationMono-Regular.ttf", "liberation/LiberationMono-Bold.ttf", "liberation/LiberationMono-Italic.ttf", "liberation/LiberationMono-BoldItalic.ttf"],
  },
};
const fontCache = new Map();
async function readFont(family, bold, italic) {
  const table = FONT_FILES[process.platform] || FONT_FILES.linux;
  const files = table[family] || table.Arial;
  const name = files[(bold ? 1 : 0) + (italic ? 2 : 0)];
  const dirs = process.platform === "win32"
    ? [path.join(process.env.WINDIR || "C:\\Windows", "Fonts"), path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts")]
    : ["/usr/share/fonts/truetype", "/usr/share/fonts"];
  for (const dir of dirs) {
    const file = path.join(dir, name);
    if (fontCache.has(file)) return fontCache.get(file);
    try {
      const buf = await fs.readFile(file);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      fontCache.set(file, bytes);
      return bytes;
    } catch {}
  }
  return family === "Arial" ? null : readFont("Arial", bold, italic);
}
ipcMain.handle("load-font", (_e, family, bold, italic) => readFont(family, !!bold, !!italic));

ipcMain.handle("log", (_e, msg) => logLine(String(msg)));
ipcMain.handle("log-path", () => path.join(app.getPath("userData"), "dork.log"));

ipcMain.handle("file-stat", async (_e, p) => {
  try { const s = await fs.stat(p); return { size: s.size, mtime: s.mtimeMs }; } catch { return null; }
});

ipcMain.handle("ask-unsaved", async (_e, name) => {
  const r = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Save", "Don't Save", "Cancel"], defaultId: 0, cancelId: 2,
    message: `Save changes to “${name}” before closing?`,
    detail: "Your annotations will be lost if you don't save them.",
  });
  return ["save", "discard", "cancel"][r.response];
});

ipcMain.handle("renderer-ready", () => {
  rendererReady = true;
  const files = pendingFiles;
  pendingFiles = [];
  return files;
});

ipcMain.handle("show-in-folder", (_e, p) => shell.showItemInFolder(p));

// ---- Single instance: a second launch opens its files in the existing window ----
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    sendFiles(pdfArgs(argv));
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  app.on("open-file", (e, p) => { e.preventDefault(); sendFiles([p]); }); // macOS

  if (process.platform === "win32") app.setAppUserModelId("app.dork.reader");
  app.whenReady().then(() => {
    protocol.handle("app", async (req) => {
      const { pathname } = new URL(req.url);
      const file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
      if (!file.startsWith(ROOT)) return new Response("Forbidden", { status: 403 });
      try {
        const body = await fs.readFile(file);
        return new Response(body, {
          headers: { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" },
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    });
    pendingFiles.push(...pdfArgs(process.argv));
    buildMenu();
    createWindow();
    app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}

