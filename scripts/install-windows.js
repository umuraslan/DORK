// Builds DORK's Windows installer and installs it for the current user, in one step.
// Works from Windows itself (PowerShell / cmd) and from WSL.
//
//   npm run install:windows      build DORK-Setup-<version>.exe and install it (also updates)
//   npm run uninstall:windows    remove DORK
//   npm run default:windows      open Settings → Default apps to make DORK the default PDF app
//
// Options: --no-build  install the installer already in dist/ instead of building a new one
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const pkg = require(path.join(ROOT, "package.json"));
const SETUP = path.join(ROOT, "dist", pkg.build.nsis.artifactName.replace("${version}", pkg.version));
const isWin = process.platform === "win32";
const isWSL = process.platform === "linux" && /microsoft/i.test(os.release());
const args = new Set(process.argv.slice(2));

if (!isWin && !isWSL) {
  console.error("This installs DORK on Windows. Run it on Windows or in WSL (on Linux, use `npm run dist:linux`).");
  process.exit(1);
}

/** Run a PowerShell command and return its output. */
function ps(command) {
  return execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
    `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], { encoding: "utf8", cwd: isWSL ? "/mnt/c" : undefined }).replace(/\r/g, "").trim();
}
/** Windows path → a path this process can use with fs. */
const local = (winPath) => (isWSL ? execFileSync("wslpath", [winPath], { encoding: "utf8" }).trim() : winPath);
/** A path of this process → Windows path. */
const toWin = (p) => (isWSL ? execFileSync("wslpath", ["-w", p], { encoding: "utf8" }).trim() : p);

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const running = () => {
  const out = execFileSync("tasklist.exe", ["/FO", "CSV", "/NH"], { encoding: "utf8", cwd: isWSL ? "/mnt/c" : undefined });
  return /^"(Dork|Folio)\.exe"/im.test(out);
};

/** Close DORK politely (like clicking X), so it can ask about unsaved changes. */
function stopRunning() {
  if (!running()) return;
  console.log("==> DORK is open; asking it to close (answer its 'save changes?' prompt if one appears)…");
  for (const exe of ["Dork.exe", "Folio.exe"]) spawnSync("taskkill.exe", ["/IM", exe], { stdio: "ignore", cwd: isWSL ? "/mnt/c" : undefined });
  for (let i = 0; i < 120 && running(); i++) sleep(1000);
  if (running()) { console.error("DORK is still open. Close it yourself, then run this again."); process.exit(1); }
}

/** The uninstaller registered by DORK's installer, if DORK is installed. */
function installedUninstaller() {
  const out = ps("Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'DORK*' } | Select-Object -First 1 -ExpandProperty QuietUninstallString");
  return out || null;
}

/** Shortcuts and files from builds made before the installer existed (or from when DORK was called Folio). */
function removeOldInstalls() {
  const programs = local(ps("[Environment]::GetFolderPath('LocalApplicationData')") + "\\Programs");
  const desktop = local(ps("[Environment]::GetFolderPath('Desktop')"));
  const startMenu = local(ps("[Environment]::GetFolderPath('Programs')"));
  for (const dir of ["Folio", "Dork"]) {
    const d = path.join(programs, dir);
    const managed = fs.existsSync(d) && fs.readdirSync(d).some((f) => /^Uninstall /i.test(f));
    if (fs.existsSync(d) && !managed) fs.rmSync(d, { recursive: true, force: true });
  }
  // (an old "Dork.lnk" is the same file as the installer's "DORK.lnk" on Windows, so it gets replaced)
  for (const where of [desktop, startMenu]) fs.rmSync(path.join(where, "Folio.lnk"), { force: true });
  return { desktop, startMenu };
}

function openDefaultAppsSettings() {
  ps("Start-Process 'ms-settings:defaultapps?registeredAppUser=Dork'");
  console.log("Settings opened: click 'Set default' next to DORK (Windows only lets you choose the default yourself).");
}

if (args.has("--set-default")) {
  openDefaultAppsSettings();
  process.exit(0);
}

if (args.has("--uninstall")) {
  stopRunning();
  const un = installedUninstaller();
  if (un) {
    console.log("==> Running DORK's uninstaller");
    // e.g. "C:\...\Uninstall Dork.exe" /currentuser /S
    const m = un.match(/^"([^"]+)"\s*(.*)$/);
    const exe = m ? m[1] : un, rest = m ? m[2].split(/\s+/).filter(Boolean) : ["/S"];
    const r = spawnSync(local(exe), rest, { stdio: "inherit" });
    if (r.error || r.status !== 0) { console.error(`The uninstaller failed; remove DORK from Settings → Apps instead.`); process.exit(1); }
  }
  removeOldInstalls();
  console.log("DORK removed from Windows.");
  process.exit(0);
}

// ---- install / update ----
if (!args.has("--no-build") || !fs.existsSync(SETUP)) {
  console.log("==> Building the installer…");
  const r = spawnSync(process.execPath, [path.join(__dirname, "dist-win.js")], { stdio: "inherit", cwd: ROOT });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
stopRunning();
const { desktop, startMenu } = removeOldInstalls();

// Windows programs run more reliably from a Windows folder than from inside WSL's file system.
let setup = SETUP;
let tempCopy = null;
if (isWSL) {
  tempCopy = path.join(local(ps("[IO.Path]::GetTempPath()")), path.basename(SETUP));
  fs.copyFileSync(SETUP, tempCopy);
  fs.chmodSync(tempCopy, 0o755); // files written from WSL are not executable for Windows otherwise
  setup = tempCopy;
}
console.log(`==> Installing ${path.basename(SETUP)}`);
// Started directly rather than through PowerShell: some security tools stop PowerShell from
// launching programs. /S installs silently; the call returns when the installer has finished.
const result = spawnSync(setup, ["/S"], { stdio: "inherit", cwd: path.dirname(setup) });
if (tempCopy) fs.rmSync(tempCopy, { force: true });
if (result.error || result.status !== 0) {
  console.error(`The installer could not run (${result.error?.message || `exit code ${result.status}`}).`);
  console.error(`Run ${toWin(SETUP)} yourself to install DORK.`);
  process.exit(1);
}

// electron-builder chooses the folder (and keeps it on updates): it is where the uninstaller is.
const un = installedUninstaller();
const installWin = un && path.win32.dirname((un.match(/^"([^"]+)"/) || [, un])[1]);
const installDir = installWin ? local(installWin) : null;
if (!installDir || !fs.existsSync(path.join(installDir, "Dork.exe"))) {
  console.error(`The installer did not finish. Run ${toWin(SETUP)} yourself to install DORK.`);
  process.exit(1);
}

// Some setups (OneDrive's Desktop folder, ransomware protection) block the installer from writing
// the Desktop shortcut; copy it from the Start menu then.
const lnk = path.join(startMenu, "DORK.lnk");
if (!fs.existsSync(path.join(desktop, "DORK.lnk")) && fs.existsSync(lnk)) {
  try { fs.copyFileSync(lnk, path.join(desktop, "DORK.lnk")); } catch { console.log("   (could not add the Desktop shortcut; DORK is in the Start menu)"); }
}
console.log(`Done. DORK is installed in ${toWin(installDir)}.`);
console.log("Start it from the Desktop or the Start menu. To make it your default PDF app: npm run default:windows");
