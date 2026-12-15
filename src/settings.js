// User preferences, persisted in localStorage.
const KEY = "folio.settings.v1";

export const ACCENTS = ["#e5484d", "#f76b15", "#ffc53d", "#30a46c", "#12a594", "#0090ff", "#6e56cf", "#d6409f", "#8b8d98"];

export const DEFAULTS = {
  theme: "system",
  accent: ACCENTS[0],
  reading: "normal",
  zoom: "auto",
  scroll: 0,
  spread: 0,
  sidebar: true,
  remember: true,
  sidebarWidth: 220,
  annot: {
    highlight: { color: "#ffd84d", size: 12 },
    ink: { color: "#e5484d", size: 3, opacity: 100 },
    freetext: { color: "#1d2127", size: 14 },
  },
};

let current = load();
const listeners = new Set();

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { ...structuredClone(DEFAULTS), ...saved, annot: { ...structuredClone(DEFAULTS.annot), ...(saved.annot || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const settings = new Proxy({}, {
  get: (_t, k) => current[k],
  set: (_t, k, v) => { current[k] = v; persist(k); return true; },
});

export function persist(key) {
  localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((fn) => fn(key));
}

export function resetSettings() {
  current = structuredClone(DEFAULTS);
  persist("*");
}

export function onSettingsChange(fn) { listeners.add(fn); }

// ---- Per-document memory (last page / zoom) ----
const POS_KEY = "folio.positions.v1";
export function docKey(name, size) { return `${name}::${size}`; }
export function getPosition(key) {
  try { return JSON.parse(localStorage.getItem(POS_KEY) || "{}")[key] || null; } catch { return null; }
}
export function setPosition(key, pos) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem(POS_KEY) || "{}"); } catch {}
  all[key] = { ...pos, t: Date.now() };
  const entries = Object.entries(all).sort((a, b) => b[1].t - a[1].t).slice(0, 200);
  localStorage.setItem(POS_KEY, JSON.stringify(Object.fromEntries(entries)));
}

// ---- Recent files (desktop) ----
const RECENT_KEY = "folio.recent.v1";
export function getRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; }
}
export function addRecent(path, name) {
  const list = getRecent().filter((r) => r.path !== path);
  list.unshift({ path, name, t: Date.now() });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
}
export function removeRecent(path) {
  localStorage.setItem(RECENT_KEY, JSON.stringify(getRecent().filter((r) => r.path !== path)));
}
