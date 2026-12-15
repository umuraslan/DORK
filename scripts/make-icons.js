// Draws DORK's icon (a white DNA double helix on the red rounded square) and writes build/icon.png, build/icon.ico
// (16–256 px) and src/icon.svg. Run with: npm run icons
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const OUT = path.join(__dirname, "..", "build");

// DNA double helix: x = 32 + A·cos(2π(y − top)/P + phase)
const CX = 32;
function helix({ top, bottom, A, turns, small }) {
  const P = (bottom - top) / turns;
  const x = (y, phase) => CX + A * Math.cos((2 * Math.PI * (y - top)) / P + phase);
  const strand = (phase) => {
    let d = "";
    for (let y = top; y <= bottom + 1e-9; y += 0.25) d += `${d ? "L" : "M"}${x(y, phase).toFixed(2)} ${y.toFixed(2)}`;
    return d;
  };
  const rungs = [];
  if (!small) {
    // base pairs: an eighth of a turn either side of every widest point, which spaces them evenly
    for (let e = top; e <= bottom + 1e-9; e += P / 2) {
      for (const y of [e - P / 8, e + P / 8]) {
        if (y < top + 1 || y > bottom - 1) continue;
        const a = x(y, 0), b = x(y, Math.PI);
        rungs.push(`M${(Math.min(a, b) + 3).toFixed(2)} ${y.toFixed(2)}H${(Math.max(a, b) - 3).toFixed(2)}`);
      }
    }
  }
  return { back: strand(Math.PI), front: strand(0), rungs: rungs.join("") };
}
const svg = (s) => {
  const small = s <= 24;
  const h = helix(small ? { top: 14, bottom: 50, A: 11, turns: 1, small } : { top: 12.5, bottom: 51.5, A: 11, turns: 1.5 });
  const w = small ? 7 : 4.6;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 64 64">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0565b"/><stop offset="1" stop-color="#c9353a"/></linearGradient></defs>
<rect x="2" y="2" width="60" height="60" rx="14" fill="url(#g)"/>
<path d="${h.back}" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>
${h.rungs ? `<path d="${h.rungs}" stroke="#fff" stroke-opacity=".7" stroke-width="2.4" stroke-linecap="round"/>` : ""}
<path d="${h.front}" fill="none" stroke="#fff" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
};

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 512, height: 512, transparent: true, frame: false, webPreferences: { offscreen: true } });
  const render = async (s) => {
    w.setSize(Math.max(s, 64), Math.max(s, 64));
    await w.loadURL("data:text/html," + encodeURIComponent(`<body style="margin:0;background:transparent">${svg(s)}</body>`));
    await new Promise((r) => setTimeout(r, 200));
    return (await w.webContents.capturePage({ x: 0, y: 0, width: s, height: s })).resize({ width: s, height: s }).toPNG();
  };
  const pngs = [];
  for (const s of [16, 24, 32, 48, 64, 128, 256]) pngs.push([s, await render(s)]);
  fs.writeFileSync(`${OUT}/icon.png`, await render(512));
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length; const dirs = [];
  for (const [s, png] of pngs) {
    const d = Buffer.alloc(16);
    d.writeUInt8(s >= 256 ? 0 : s, 0); d.writeUInt8(s >= 256 ? 0 : s, 1); d.writeUInt16LE(1, 4); d.writeUInt16LE(32, 6);
    d.writeUInt32LE(png.length, 8); d.writeUInt32LE(offset, 12); offset += png.length; dirs.push(d);
  }
  fs.writeFileSync(`${OUT}/icon.ico`, Buffer.concat([head, ...dirs, ...pngs.map((p) => p[1])]));
  fs.writeFileSync(path.join(__dirname, "..", "src", "icon.svg"), svg(64));
  console.log("icons written"); app.exit(0);
});
