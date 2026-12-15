// electron-builder afterPack hook: puts DORK's icon and version info into DORK.exe before the
// installer is made. Runs rcedit natively on Windows, through Windows interop under WSL, or with
// wine on other systems when it is installed. Without any of them the build still succeeds, but
// the .exe keeps Electron's default icon.
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const RCEDIT = path.join(__dirname, "..", "node_modules", "rcedit", "bin", "rcedit-x64.exe");
const isWSL = () => process.platform === "linux" && /microsoft/i.test(os.release());
const hasWine = () => { try { execFileSync("wine", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const info = context.packager.appInfo;
  const exe = path.join(context.appOutDir, `${info.productFilename}.exe`);
  const icon = path.join(__dirname, "..", "build", "icon.ico");
  const args = (exePath, iconPath) => [
    exePath, "--set-icon", iconPath,
    "--set-version-string", "FileDescription", "DORK - Document Organizer & Reading Kit",
    "--set-version-string", "ProductName", info.productName,
    "--set-version-string", "CompanyName", info.productName,
    "--set-version-string", "OriginalFilename", `${info.productFilename}.exe`,
    "--set-file-version", info.version, "--set-product-version", info.version,
  ];

  if (process.platform === "win32") {
    execFileSync(RCEDIT, args(exe, icon));
  } else if (isWSL()) {
    // Windows programs can't reliably rewrite files inside the Linux file system, so the exe is
    // edited in the Windows temp folder and copied back.
    const winTemp = execFileSync("cmd.exe", ["/c", "echo %TEMP%"], { cwd: "/mnt/c", encoding: "utf8" }).trim();
    const tempLinux = execFileSync("wslpath", [winTemp], { encoding: "utf8" }).trim();
    const work = path.join(tempLinux, `dork-rcedit-${process.pid}`);
    fs.mkdirSync(work, { recursive: true });
    try {
      for (const [from, name] of [[exe, "app.exe"], [icon, "icon.ico"], [RCEDIT, "rcedit.exe"]]) fs.copyFileSync(from, path.join(work, name));
      fs.chmodSync(path.join(work, "rcedit.exe"), 0o755);
      execFileSync(path.join(work, "rcedit.exe"), args("app.exe", "icon.ico"), { cwd: work });
      fs.copyFileSync(path.join(work, "app.exe"), exe);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  } else if (hasWine()) {
    execFileSync("wine", [RCEDIT, ...args(exe, icon)]);
  } else {
    console.warn("  • afterPack: rcedit needs Windows, WSL or wine; DORK.exe keeps the default icon");
    return;
  }
  console.log(`  • afterPack: icon and version info set on ${path.basename(exe)}`);
};
