// Builds the Windows installer (dist/DORK-Setup-<version>.exe) on Windows, Linux or WSL.
// On Linux and WSL, scripts/wine stands in for wine (see the comment in that file).
const { spawnSync } = require("child_process");
const path = require("path");

const env = { ...process.env };
if (process.platform !== "win32") env.PATH = `${path.join(__dirname, "wine")}${path.delimiter}${env.PATH}`;
const cli = path.join(__dirname, "..", "node_modules", "electron-builder", "cli.js");
const r = spawnSync(process.execPath, [cli, "--win", "nsis", "--x64", ...process.argv.slice(2)], { stdio: "inherit", env, cwd: path.join(__dirname, "..") });
process.exit(r.status ?? 1);
