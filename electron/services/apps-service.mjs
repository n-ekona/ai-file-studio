// Application launcher scan: one pass over the usual install folders and the Start
// menu, so the UI can list programs as cards instead of searching folder by folder.
// A user-chosen folder is scanned too, which is the main way apps get added.
import fsp from "node:fs/promises";
import path from "node:path";

const MAX_APPS = 3000;
const MAX_DEPTH_FILES = 3;
const MAX_DEPTH_MENU = 6;
const MAX_DEPTH_PICKED = 6;
const TIME_BUDGET_MS = 8000;
const PICK_BUDGET_MS = 20000;
const CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** Folders that never hold a program the user starts. */
const SKIP_DIRS = new Set([
  "$recycle.bin",
  "system volume information",
  "windows",
  "winsxs",
  "installer",
  "node_modules",
  ".git",
  "temp",
  "tmp",
  "cache",
  ".cache",
  "logs",
  "redist",
  "vc_redist",
  "dotnet",
  "uninstall",
  "uninst",
  "uninstallers",
]);

/** Installers and helpers that look like apps but only break when started. */
const SKIP_FILE =
  /^(unins\d*|uninstall(er)?|setup|install(er)?|update|updater|upgrade|crashpad_handler|crashreporter|elevate|vc_redist.*|vcredist.*|dotnet.*|oobelib|msiexec|.*-uninstall.*)\.(exe|lnk)$/i;

function scanRoots() {
  const env = process.env;
  const out = [];
  const add = (dir, kind, depth) => {
    if (dir) out.push({ dir, kind, depth });
  };
  add(env.ProgramData && path.join(env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs"), "menu", MAX_DEPTH_MENU);
  add(env.APPDATA && path.join(env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs"), "menu", MAX_DEPTH_MENU);
  add(env.USERPROFILE && path.join(env.USERPROFILE, "Desktop"), "menu", 2);
  add(env.PUBLIC && path.join(env.PUBLIC, "Desktop"), "menu", 2);
  add(env.ProgramFiles, "files", MAX_DEPTH_FILES);
  add(env["ProgramFiles(x86)"], "files", MAX_DEPTH_FILES);
  add(env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"), "files", MAX_DEPTH_FILES);
  return out;
}

function cleanName(full) {
  const base = path.basename(full, path.extname(full));
  const tidy = base
    .replace(/\s*[-–—]\s*(ショートカット|Shortcut)$/i, "")
    .replace(/_+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return tidy || base;
}

async function walk(root, deadline) {
  const found = [];
  const queue = [{ dir: root.dir, depth: 0 }];
  while (queue.length && found.length < MAX_APPS && Date.now() < deadline) {
    const { dir, depth } = queue.shift();
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      // A missing or locked folder must not stop the whole scan.
      continue;
    }
    for (const d of dirents) {
      const full = path.join(dir, d.name);
      const lower = d.name.toLowerCase();
      if (d.isDirectory()) {
        if (depth >= root.depth || SKIP_DIRS.has(lower)) continue;
        queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      const ext = path.extname(lower);
      // "files" roots hold programs only; menu and picked-folder roots also take shortcuts.
      const ok = root.kind === "files" ? ext === ".exe" : ext === ".lnk" || ext === ".exe";
      if (!ok) continue;
      if (SKIP_FILE.test(lower)) continue;
      // Files such as "[.exe" carry no real name and would show as a blank card.
      if (!/[\p{L}\p{N}]/u.test(path.basename(lower, ext))) continue;
      found.push(full);
    }
  }
  return found;
}

function lower(value) {
  return String(value || "").toLowerCase();
}

async function entryFor(full, extra = {}) {
  const info = await fsp.stat(full);
  const ext = path.extname(full).slice(1).toLowerCase();
  return {
    id: full,
    path: full,
    name: cleanName(full),
    dir: path.dirname(full),
    ext,
    size: info.size,
    mtime: info.mtimeMs,
    shortcut: ext === "lnk",
    ...extra,
  };
}

/**
 * List startable programs. The result is cached on disk for half a day, because a
 * full scan of Program Files takes a moment and the list rarely changes.
 */
export async function listApps({ force = false, cacheDir = "" } = {}) {
  const cacheFile = cacheDir ? path.join(cacheDir, "apps-cache.json") : "";
  const store = await readStore(cacheDir);

  const hidden = new Set(store.hidden.map(lower));
  let manual = store.manual.slice();
  let scannedAt = Number(store.scannedAt) || 0;

  // Rescan only the folders the user picked. With no picked folder the list stays
  // empty: a rescan must never fill itself from system folders on its own.
  if (force && store.sources.length) {
    const deadline = Date.now() + PICK_BUDGET_MS;
    const next = [];
    const seen = new Set();
    for (const source of store.sources) {
      if (Date.now() >= deadline) break;
      const st = await fsp.stat(source).catch(() => null);
      if (!st || !st.isDirectory()) continue;
      const found = await walk({ dir: source, kind: "picked", depth: MAX_DEPTH_PICKED }, deadline);
      for (const full of found) {
        const key = lower(full);
        if (seen.has(key) || wordless(full)) continue;
        seen.add(key);
        try {
          const entry = await entryFor(full, { manual: true });
          if (!hidden.has(key)) next.push(entry);
        } catch {
          // A file deleted during the scan simply drops out.
        }
      }
    }
    manual = next;
    scannedAt = Date.now();
    store.manual = manual;
    store.scannedAt = scannedAt;
    await writeStore(cacheDir, store);
  }

  // Apps the user removed by hand stay out of the list.
  const seenPaths = new Set();
  const merged = [];
  for (const app of manual) {
    const key = lower(app?.path);
    if (!key || hidden.has(key) || seenPaths.has(key)) continue;
    seenPaths.add(key);
    merged.push(app);
  }
  merged.sort((a, b) => String(a.name).localeCompare(String(b.name), "ja"));
  return { apps: merged, folders: store.folders, scannedAt, cached: !force };
}

// ---------------------------------------------------------------- app store
// The user's own data lives in apps-store.json under the user data dir:
//   manual  - apps found by scanning a folder the user picked
//   hidden  - apps the user deleted from the list
//   folders - folders the user made to group apps (paths inside)

const STORE_FILE = "apps-store.json";
const LEGACY_MANUAL_FILE = "manual-apps.json";

function emptyStore() {
  return { manual: [], hidden: [], folders: [], sources: [], scannedAt: 0 };
}

async function readStore(cacheDir) {
  const file = cacheDir ? path.join(cacheDir, STORE_FILE) : "";
  if (!file) return emptyStore();
  try {
    const raw = JSON.parse(await fsp.readFile(file, "utf8"));
    return {
      manual: Array.isArray(raw?.manual) ? raw.manual : [],
      hidden: Array.isArray(raw?.hidden) ? raw.hidden.map(String) : [],
      folders: Array.isArray(raw?.folders) ? raw.folders.filter((f) => f && typeof f.id === "string") : [],
      sources: Array.isArray(raw?.sources) ? raw.sources.map(String).filter(Boolean) : [],
      scannedAt: Number(raw?.scannedAt) || 0,
    };
  } catch {
    // Migrate the older manual-apps.json, which held only hand-added entries.
    try {
      const old = JSON.parse(await fsp.readFile(path.join(cacheDir, LEGACY_MANUAL_FILE), "utf8"));
      if (Array.isArray(old?.apps)) return { ...emptyStore(), manual: old.apps };
    } catch {
      /* no store yet */
    }
    return emptyStore();
  }
}

async function writeStore(cacheDir, store) {
  const file = cacheDir ? path.join(cacheDir, STORE_FILE) : "";
  if (!file) return;
  await fsp.writeFile(file, JSON.stringify(store));
}

/**
 * Scan one folder the user picked and keep every program inside it. This replaces
 * adding apps one file at a time: one pick covers a whole install folder.
 */
export async function scanAppFolder({ folderPath, cacheDir }) {
  const root = path.resolve(String(folderPath || ""));
  const st = await fsp.stat(root).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error("フォルダが見つかりません");

  const deadline = Date.now() + PICK_BUDGET_MS;
  const found = await walk({ dir: root, kind: "picked", depth: MAX_DEPTH_PICKED }, deadline);
  const store = await readStore(cacheDir);
  const sourceKey = lower(root);
  if (!store.sources.some((s) => lower(s) === sourceKey)) store.sources.push(root);
  store.scannedAt = Date.now();
  const hidden = new Set(store.hidden.map(lower));
  const known = new Set(store.manual.map((a) => lower(a?.path)));
  const added = [];
  for (const full of found) {
    const key = lower(full);
    if (wordless(full)) continue;
    // Picking a folder is an explicit request, so a removed app comes back.
    hidden.delete(key);
    if (known.has(key)) continue;
    known.add(key);
    try {
      const entry = await entryFor(full, { manual: true });
      store.manual.push(entry);
      added.push(entry);
    } catch {
      /* file moved away during the scan */
    }
  }
  store.hidden = [...hidden];
  await writeStore(cacheDir, store);
  return { apps: added, total: found.length };
}

/** "[.exe" and friends carry no name and would show as a blank card. */
function wordless(full) {
  return !/[\p{L}\p{N}]/u.test(path.basename(full, path.extname(full)));
}

/**
 * Add single programs (.exe) or shortcuts (.lnk) straight to the app list, without
 * scanning their folder. Used by "アプリ一覧に追加" in the file context menu.
 */
export async function addApps({ paths, cacheDir } = {}) {
  const list = (Array.isArray(paths) ? paths : []).map(String).filter(Boolean);
  const store = await readStore(cacheDir);
  const hidden = new Set(store.hidden.map(lower));
  const known = new Set(store.manual.map((a) => lower(a?.path)));
  const added = [];
  for (const full of list) {
    const ext = path.extname(full).toLowerCase();
    if (ext !== ".exe" && ext !== ".lnk") continue;
    const st = await fsp.stat(full).catch(() => null);
    if (!st || st.isDirectory()) continue;
    const key = lower(full);
    hidden.delete(key);
    if (known.has(key)) continue;
    known.add(key);
    try {
      const entry = await entryFor(full, { manual: true });
      store.manual.push(entry);
      added.push(entry);
    } catch {
      /* file moved away */
    }
  }
  store.hidden = [...hidden];
  await writeStore(cacheDir, store);
  return { apps: added, total: list.length };
}

/** Drop an app from the list for good, and out of any folder that held it. */
export async function removeApp({ filePath, cacheDir }) {
  const target = lower(filePath);
  if (!target) return false;
  const store = await readStore(cacheDir);
  store.manual = store.manual.filter((a) => lower(a?.path) !== target);
  if (!store.hidden.some((p) => lower(p) === target)) store.hidden.push(String(filePath));
  for (const f of store.folders) {
    f.paths = (f.paths || []).filter((p) => lower(p) !== target);
  }
  await writeStore(cacheDir, store);
  return true;
}

/** Replace the whole folder list; the renderer owns the arrangement. */
export async function saveAppFolders({ folders, cacheDir }) {
  const store = await readStore(cacheDir);
  const list = Array.isArray(folders) ? folders : [];
  const clean = list
    .filter((f) => f && typeof f.id === "string" && f.id)
    .map((f) => ({
      id: String(f.id),
      name: String(f.name || "フォルダ").slice(0, 60),
      paths: [...new Set((Array.isArray(f.paths) ? f.paths : []).map(String))],
    }));
  store.folders = clean;
  await writeStore(cacheDir, store);
  return clean;
}
