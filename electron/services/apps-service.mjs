// Application launcher scan: one pass over the usual install folders and the Start
// menu, so the UI can list programs as cards instead of searching folder by folder.
import fsp from "node:fs/promises";
import path from "node:path";

const MAX_APPS = 3000;
const MAX_DEPTH_FILES = 3;
const MAX_DEPTH_MENU = 6;
const TIME_BUDGET_MS = 8000;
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
      if (root.kind === "menu" ? ext !== ".lnk" && ext !== ".exe" : ext !== ".exe") continue;
      if (SKIP_FILE.test(lower)) continue;
      // Files such as "[.exe" carry no real name and would show as a blank card.
      if (!/[\p{L}\p{N}]/u.test(path.basename(lower, ext))) continue;
      found.push(full);
    }
  }
  return found;
}

/**
 * List startable programs. The result is cached on disk for half a day, because a
 * full scan of Program Files takes a moment and the list rarely changes.
 */
export async function listApps({ force = false, cacheDir = "" } = {}) {
  const cacheFile = cacheDir ? path.join(cacheDir, "apps-cache.json") : "";
  if (!force && cacheFile) {
    try {
      const raw = JSON.parse(await fsp.readFile(cacheFile, "utf8"));
      const at = Number(raw?.at || 0);
      if (Array.isArray(raw?.apps) && Date.now() - at < CACHE_MAX_AGE_MS) {
        return { apps: raw.apps, scannedAt: at, cached: true };
      }
    } catch {
      // No usable cache: fall through to a fresh scan.
    }
  }

  const deadline = Date.now() + TIME_BUDGET_MS;
  const seen = new Set();
  const apps = [];
  for (const root of scanRoots()) {
    if (Date.now() >= deadline || apps.length >= MAX_APPS) break;
    try {
      const st = await fsp.stat(root.dir);
      if (!st.isDirectory()) continue;
    } catch {
      continue;
    }
    for (const full of await walk(root, deadline)) {
      const key = full.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let info;
      try {
        info = await fsp.stat(full);
      } catch {
        continue;
      }
      const ext = path.extname(full).slice(1).toLowerCase();
      apps.push({
        id: full,
        path: full,
        name: cleanName(full),
        dir: path.dirname(full),
        ext,
        size: info.size,
        mtime: info.mtimeMs,
        shortcut: ext === "lnk",
      });
    }
  }

  apps.sort((a, b) => a.name.localeCompare(b.name, "ja"));
  const scannedAt = Date.now();
  if (cacheFile) {
    void fsp.writeFile(cacheFile, JSON.stringify({ at: scannedAt, apps })).catch(() => {});
  }
  return { apps, scannedAt, cached: false };
}
