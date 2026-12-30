// Filesystem access layer: paged, cached directory listing, metadata, safe mutations.
// Everything here runs in the Electron main process so the UI thread is never blocked.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { kindOf, extOf, isTextPreviewable } from "./kinds.mjs";

const collator = new Intl.Collator(["ja", "en"], { numeric: true, sensitivity: "base" });

export const SKIP_INDEX_DIRS = new Set([
  "$recycle.bin", "system volume information", "node_modules", ".git", ".svn", ".hg",
  ".cache", "windows", "winsxs", "program files", "program files (x86)", "programdata",
  "appdata", "anaconda3", "site-packages", "__pycache__", ".venv", "venv",
]);

/** dir -> { at, names: [{name, isDir}] } — avoids re-reading a huge directory per page. */
const nameCache = new Map();
const statCache = new Map();
/** dir|sort|order -> { v, rendered } — the sorted view of a folder, reused by every page. */
const renderedCache = new Map();
/** Bumped whenever a directory's names are re-read, so a stale sorted view is dropped. */
let nameSeq = 0;
/** Merged workspace listings — recomputed at most every few seconds while scrolling. */
const rootsCache = new Map();
const NAME_TTL = 4000;
const STAT_TTL = 60_000;
// A long session walks through many folders. Without a cap these maps keep every
// name and stat of every visited folder in RAM until the app quits.
const NAME_CACHE_MAX = 24;
const STAT_CACHE_MAX = 8000;
const ROOTS_CACHE_MAX = 6;
const RENDERED_CACHE_MAX = 4;

function capSet(map, key, value, max) {
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function invalidatePath(target) {
  const dir = path.dirname(target);
  nameCache.delete(dir);
  nameCache.delete(target);
  statCache.delete(target);
  statCache.delete(dir);
  renderedCache.clear();
}

export function clearCaches() {
  nameCache.clear();
  statCache.clear();
  rootsCache.clear();
  renderedCache.clear();
}

async function nativeListDir(dir) {
  if (!nativeExe) return null;
  return new Promise((resolve) => {
    execFile(
      nativeExe,
      ["list", dir],
      { windowsHide: true, timeout: 20000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null);
        const names = [];
        for (const line of String(stdout).split(/\r?\n/)) {
          const text = line.trim();
          if (!text) continue;
          let obj;
          try {
            obj = JSON.parse(text);
          } catch {
            return resolve(null); // malformed output: fall back to JS readdir
          }
          if (typeof obj?.name !== "string") continue;
          names.push({
            name: obj.name,
            isDir: !!obj.isDir,
            size: Number.isFinite(obj.size) ? obj.size : 0,
            mtime: Number.isFinite(obj.mtime) ? obj.mtime : 0,
            ctime: Number.isFinite(obj.ctime) ? obj.ctime : 0,
          });
        }
        // An empty folder and a failed enumeration both yield no lines; tell them
        // apart by checking the directory still exists.
        if (!names.length) {
          try {
            if (!fs.statSync(dir).isDirectory()) return resolve(null);
          } catch {
            return resolve(null);
          }
        }
        resolve(names);
      },
    );
  });
}

async function readNames(dir) {
  const hit = nameCache.get(dir);
  if (hit && Date.now() - hit.at < NAME_TTL) return hit.names;
  // Prefer the Rust helper: on Windows its directory enumeration already carries
  // size/mtime/ctime, so a NAS folder needs one round trip instead of one per file.
  const native = await nativeListDir(dir);
  const names = native
    ? native
    : await (async () => {
        const dirents = await fsp.readdir(dir, { withFileTypes: true });
        return dirents.map((d) => ({ name: d.name, isDir: d.isDirectory() }));
      })();
  capSet(nameCache, dir, { at: Date.now(), names, v: ++nameSeq }, NAME_CACHE_MAX);
  return names;
}

async function statOne(dir, name, isDirHint) {
  const full = path.join(dir, name);
  const hit = statCache.get(full);
  if (hit && Date.now() - hit.at < STAT_TTL) return hit.entry;
  let entry;
  try {
    const st = await fsp.stat(full);
    const isDir = st.isDirectory();
    entry = {
      path: full,
      name,
      ext: isDir ? "" : extOf(name),
      isDir,
      kind: kindOf(name, isDir),
      size: isDir ? 0 : st.size,
      mtime: st.mtimeMs,
      ctime: st.birthtimeMs || st.ctimeMs,
      readonly: false,
    };
  } catch (err) {
    // Broken symlink / permission denied / vanished file: keep a placeholder so the
    // folder still lists instead of the whole view failing.
    entry = {
      path: full,
      name,
      ext: extOf(name),
      isDir: Boolean(isDirHint),
      kind: kindOf(name, Boolean(isDirHint)),
      size: 0,
      mtime: 0,
      ctime: 0,
      error: err.code === "EACCES" ? "アクセス権限がありません" : "読み取れませんでした",
    };
  }
  capSet(statCache, full, { at: Date.now(), entry }, STAT_CACHE_MAX);
  return entry;
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function statAll(dir, names, pool = 64) {
  return mapPool(names, pool, (n) => statOne(dir, n.name, n.isDir));
}

function sortEntries(entries, sort, order) {
  const dir = order === "asc" ? 1 : -1;
  const byName = (a, b) => collator.compare(a.name, b.name) * dir;
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    switch (sort) {
      case "date":
        return (a.mtime - b.mtime) * dir || byName(a, b);
      case "size":
        return (a.size - b.size) * dir || byName(a, b);
      case "kind":
        return collator.compare(a.kind, b.kind) * dir || byName(a, b);
      case "ext":
        return collator.compare(a.ext, b.ext) * dir || byName(a, b);
      default:
        return byName(a, b);
    }
  });
  return entries;
}

function friendlyFsError(err, target) {
  // Messages we raised ourselves are already user-facing: never bury them in a code.
  if (err?.custom) return new Error(err.message);
  const code = err?.code || "EUNKNOWN";
  const messages = {
    EACCES: "アクセス権限がありません",
    EPERM: "操作が許可されていません（ファイルが使用中の可能性があります）",
    ENOENT: "ファイルまたはフォルダが見つかりません",
    ENOSPC: "ディスクの空き容量が不足しています",
    EEXIST: "同じ名前のファイルが既に存在します",
    EBUSY: "ファイルが他のアプリで使用中です",
    ENOTEMPTY: "フォルダが空ではありません",
    EROFS: "書き込みできないドライブです",
    ENAMETOOLONG: "ファイル名が長すぎます",
  };
  const base = messages[code] || `ファイル操作に失敗しました (${code})`;
  const e = new Error(target ? `${base}: ${target}` : base);
  e.code = code;
  return e;
}

/** Build a full FileEntry-like row from metadata the Rust helper already returned. */
function metaEntry(dir, n) {
  return {
    path: path.join(dir, n.name),
    name: n.name,
    ext: n.isDir ? "" : extOf(n.name),
    isDir: n.isDir,
    kind: kindOf(n.name, n.isDir),
    size: n.isDir ? 0 : n.size || 0,
    mtime: n.mtime || 0,
    ctime: n.ctime || 0,
    readonly: false,
  };
}

/** Paged directory listing with lazy metadata — the core of "100k files without freezing". */
export async function listFolder(dir, opts = {}) {
  const { offset = 0, limit = 300, sort = "name", order = "asc" } = opts;
  const target = path.resolve(dir);
  let names;
  try {
    names = await readNames(target);
  } catch (err) {
    throw friendlyFsError(err, target);
  }
  // Sorting a 100k-entry folder is the costly part of paging, so the sorted view is
  // kept until that directory's names are re-read or an operation invalidates it.
  const sortKey = `${target}\u0000${sort}\u0000${order}`;
  const version = nameCache.get(target)?.v ?? 0;
  const cached = renderedCache.get(sortKey);
  let rendered;
  const hasMeta = (n) => n && Number.isFinite(n.mtime);
  const allMeta = names.length > 0 && names.every(hasMeta);
  if (cached && cached.v === version) {
    rendered = cached.rendered;
  } else {
    if (sort === "date" || sort === "size") {
      // These sorts need metadata for the whole folder. When the Rust helper already
      // returned it (one enumeration), skip the per-file stat pass entirely.
      if (allMeta) {
        rendered = sortEntries(
          names.map((n) => metaEntry(target, n)),
          sort,
          order,
        );
      } else {
        // These sorts need metadata for the whole folder; the stat cache keeps repeats cheap.
        rendered = sortEntries(await statAll(target, names), sort, order);
      }
    } else {
      rendered = names.map((n) => {
        const base = {
          name: n.name,
          isDir: n.isDir,
          ext: n.isDir ? "" : extOf(n.name),
          kind: kindOf(n.name, n.isDir),
        };
        // Carry metadata through so the visible page needs no extra stat calls.
        if (hasMeta(n)) {
          base.path = path.join(target, n.name);
          base.size = n.isDir ? 0 : n.size || 0;
          base.mtime = n.mtime || 0;
          base.ctime = n.ctime || 0;
          base.readonly = false;
        }
        return base;
      });
      const dir = order === "asc" ? 1 : -1;
      rendered.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        if (sort === "kind") {
          return collator.compare(a.kind, b.kind) * dir || collator.compare(a.name, b.name);
        }
        if (sort === "ext") {
          return collator.compare(a.ext, b.ext) * dir || collator.compare(a.name, b.name);
        }
        return collator.compare(a.name, b.name) * dir;
      });
    }
    capSet(renderedCache, sortKey, { v: version, rendered }, RENDERED_CACHE_MAX);
  }
  const slice = rendered.slice(offset, offset + limit);
  const entries = await mapPool(slice, 32, (item) =>
    item.mtime !== undefined ? item : statOne(target, item.name, item.isDir),
  );
  return {
    path: target,
    parent: path.dirname(target) === target ? null : path.dirname(target),
    total: rendered.length,
    offset,
    entries,
    hasMore: offset + entries.length < rendered.length,
  };
}

/** Sort cheap {name,isDir,ext,kind} rows without touching the disk. */
function sortNameRows(rows, sort, order) {
  const dir = order === "asc" ? 1 : -1;
  const byName = (a, b) => collator.compare(a.name, b.name) * dir;
  rows.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (sort === "kind") return collator.compare(a.kind || "", b.kind || "") * dir || byName(a, b);
    if (sort === "ext") return collator.compare(a.ext || "", b.ext || "") * dir || byName(a, b);
    return byName(a, b);
  });
  return rows;
}

/**
 * Merge several real folders into one virtual workspace listing.
 * Only the requested page is stat-ed, so a workspace over huge folders still opens instantly.
 */
export async function listRoots(roots, opts = {}) {
  const { offset = 0, limit = 300, sort = "name", order = "asc" } = opts;
  const key = `${sort}|${order}|${roots.join("\u0000")}`;
  const hit = rootsCache.get(key);
  let rows;
  if (hit && Date.now() - hit.at < 30_000) {
    rows = hit.rows;
  } else {
    const lists = await Promise.all(
      roots.map(async (root) => {
        try {
          const names = await readNames(root);
          return names.map((n) => ({ ...n, root, ext: n.isDir ? "" : extOf(n.name), kind: kindOf(n.name, n.isDir) }));
        } catch {
          // A disconnected NAS or missing drive must not hide the whole workspace.
          return [];
        }
      }),
    );
    rows = lists.flat();
    sortNameRows(rows, sort, order);
    if (rootsCache.size > 6) rootsCache.clear();
    capSet(rootsCache, key, { at: Date.now(), rows }, ROOTS_CACHE_MAX);
  }
  const slice = rows.slice(offset, offset + limit);
  const entries = await mapPool(slice, 48, async (row) => {
    const entry = await statOne(row.root, row.name, row.isDir);
    return { ...entry, root: row.root };
  });
  return { total: rows.length, offset, entries, hasMore: offset + entries.length < rows.length, roots };
}

export async function statPaths(paths) {
  return mapPool(paths, 32, async (p) => {
    const dir = path.dirname(p);
    return statOne(dir, path.basename(p), false);
  });
}

// --- capacity ---------------------------------------------------------------
const usageCache = new Map();
const folderSizeCache = new Map();
const USAGE_TTL = 20_000;
const FOLDER_SIZE_TTL = 120_000;

/** The volume root that holds a folder: "C:\\" or "\\\\server\\share\\". */
function volumeRoot(target) {
  const full = path.resolve(String(target || ""));
  if (!full) return "";
  return path.parse(full).root || full;
}

/**
 * Windows only: read the same numbers Explorer shows. fs.statfs under-reports the total for
 * some volumes (a 7.9 TB NAS mapping comes back as 4.4 TB total with 0 used), so a wrong
 * statfs answer is replaced by this.
 */
function driveInfoUsage(root) {
  const drive = root.replace(/[\\/]+$/, "");
  const mapped = /^[A-Za-z]:$/.test(drive);
  const unc = drive.startsWith("\\\\");
  if (process.platform !== "win32" || (!mapped && !unc)) return Promise.resolve(null);
  const script = `$d=New-Object System.IO.DriveInfo('${drive}'); "{0} {1}" -f $d.TotalSize, $d.AvailableFreeSpace`;
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 8000, windowsVerbatimArguments: false },
      (err, stdout) => {
        if (err) return resolve(null);
        const [total, free] = String(stdout).trim().split(/\s+/).map(Number);
        if (!Number.isFinite(total) || total <= 0) return resolve(null);
        const available = Number.isFinite(free) ? free : 0;
        resolve({ path: root, total, free: available, used: Math.max(0, total - available) });
      },
    );
  });
}

const nativeDir = path.dirname(fileURLToPath(import.meta.url));

/** The Rust helper (native/aifs-core). Optional: empty string when it is not built. */
const nativeExe = (() => {
  const exe = process.platform === "win32" ? "aifs-core.exe" : "aifs-core";
  const candidates = [
    process.env.AIFS_NATIVE || "",
    process.resourcesPath ? path.join(process.resourcesPath, "native", exe) : "",
    path.join(nativeDir, "..", "..", "native", "bin", exe),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return "";
})();

/** Path of the Rust helper binary, or empty string when it is not available. */
export function nativeCorePath() {
  return nativeExe;
}

/** Walks a folder with the Rust helper. Resolves null when the helper is unavailable. */
function nativeFolderSize(dir, limit, timeBudget) {
  if (!nativeExe) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      nativeExe,
      ["folder-size", dir, String(limit), String(timeBudget)],
      { windowsHide: true, timeout: timeBudget + 5000, maxBuffer: 1 << 16 },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const value = JSON.parse(String(stdout));
          if (!value || typeof value.bytes !== "number") return resolve(null);
          resolve({
            path: dir,
            bytes: value.bytes,
            files: value.files,
            dirs: value.dirs,
            complete: !!value.complete,
          });
        } catch {
          resolve(null);
        }
      },
    );
  });
}

/** Used / free bytes of the volume that holds `target`. */
export async function diskUsage(target) {
  const root = volumeRoot(target);
  if (!root) return null;
  const hit = usageCache.get(root);
  if (hit && Date.now() - hit.at < USAGE_TTL) return hit.value;
  let value = null;
  try {
    const st = await fsp.statfs(root);
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bfree) * Number(st.bsize);
    const available = Number(st.bavail) * Number(st.bsize);
    if (Number.isFinite(total) && total > 0) {
      value = {
        path: root,
        total,
        free: Number.isFinite(available) ? available : free,
        used: Math.max(0, total - free),
      };
    }
  } catch {
    value = null;
  }
  // statfs answers "0 used" for a volume that is not empty when it gets the total wrong.
  if (!value || value.used <= 0) {
    const alt = await driveInfoUsage(root);
    if (alt) value = alt;
  }
  usageCache.set(root, { at: Date.now(), value });
  return value;
}

/**
 * Total size of a folder, counted on demand. Bounded by file count and time so a walk over
 * a NAS share cannot keep the main process busy for long.
 */
export async function folderSize(target, { limit = 40000, timeBudget = 5000, force = false } = {}) {
  const dir = path.resolve(String(target || ""));
  if (!dir) return null;
  const hit = folderSizeCache.get(dir);
  if (!force && hit && Date.now() - hit.at < FOLDER_SIZE_TTL) return hit.value;
  const native = await nativeFolderSize(dir, limit, timeBudget);
  if (native) {
    folderSizeCache.set(dir, { at: Date.now(), value: native });
    return native;
  }
  const started = Date.now();
  let bytes = 0;
  let files = 0;
  let dirs = 0;
  let complete = true;
  const stack = [dir];
  while (stack.length) {
    if (files >= limit || Date.now() - started > timeBudget) {
      complete = false;
      break;
    }
    const current = stack.pop();
    let dirents;
    try {
      dirents = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      const full = path.join(current, dirent.name);
      if (dirent.isDirectory()) {
        dirs++;
        stack.push(full);
        continue;
      }
      if (!dirent.isFile()) continue;
      try {
        bytes += (await fsp.stat(full)).size;
        files++;
      } catch {
        /* locked or removed while walking */
      }
      if (files >= limit || Date.now() - started > timeBudget) {
        complete = false;
        break;
      }
    }
  }
  const value = { path: dir, bytes, files, dirs, complete };
  folderSizeCache.set(dir, { at: Date.now(), value });
  return value;
}

export async function getDrives() {
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const found = await Promise.all(
    letters.map(async (l) => {
      const p = `${l}:\\`;
      try {
        await fsp.access(p);
        return p;
      } catch {
        return null;
      }
    }),
  );
  const roots = found.filter(Boolean);
  if (!roots.length) roots.push(path.parse(process.cwd()).root);
  return roots;
}

export function homeDir() {
  return os.homedir();
}

export async function createFolder(parent, name) {
  const clean = String(name || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").trim();
  if (!clean) throw new Error("フォルダ名が不正です");
  const target = path.join(parent, clean);
  try {
    await fsp.mkdir(target, { recursive: false });
  } catch (err) {
    throw friendlyFsError(err, target);
  }
  invalidatePath(target);
  return target;
}

export async function renamePath(target, newName) {
  const clean = String(newName || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").trim();
  if (!clean) throw new Error("名前が不正です");
  const ext = extOf(target);
  const hasExt = clean.includes(".");
  const finalName = !hasExt && ext ? `${clean}.${ext}` : clean;
  const dest = path.join(path.dirname(target), finalName);
  if (dest === target) return target;
  try {
    await fsp.access(dest).then(
      () => {
        throw new Error("同じ名前のファイルが既に存在します");
      },
      () => {},
    );
    await fsp.rename(target, dest);
  } catch (err) {
    if (err.message.includes("既に存在")) throw err;
    throw friendlyFsError(err, target);
  }
  invalidatePath(target);
  invalidatePath(dest);
  return dest;
}

async function uniqueDest(destDir, name) {
  let candidate = path.join(destDir, name);
  try {
    await fsp.access(candidate);
  } catch {
    return candidate;
  }
  const ext = extOf(name);
  const base = ext ? name.slice(0, -(ext.length + 1)) : name;
  for (let i = 1; i < 9999; i++) {
    candidate = path.join(destDir, `${base} (${i})${ext ? "." + ext : ""}`);
    try {
      await fsp.access(candidate);
    } catch {
      return candidate;
    }
  }
  throw new Error("保存先のファイル名を決定できませんでした");
}

/** True when child is parent itself or sits somewhere below it (Windows paths are case-insensitive). */
function isInside(child, parent) {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const fc = fold(c);
  const fp = fold(p);
  return fc === fp || fc.startsWith(fp.endsWith(path.sep) ? fp : fp + path.sep);
}

export async function transferPaths(paths, destDir, mode, onProgress) {
  const results = [];
  const destRoot = path.resolve(destDir);
  try {
    await fsp.access(destRoot);
  } catch {
    throw new Error(`保存先が見つかりません: ${destDir}`);
  }
  let index = 0;
  for (const raw of paths) {
    index++;
    onProgress?.({ kind: mode, done: index - 1, total: paths.length, current: raw });
    const src = path.resolve(raw);
    try {
      // Moving a folder into itself (or into one of its own subfolders) can never work
      // and would recurse on copy: reject it with a message the user can act on.
      if (isInside(destRoot, src)) {
        throw Object.assign(new Error("フォルダを自分自身の中には移動・コピーできません"), { custom: true });
      }
      const sameDir = path.dirname(src).toLowerCase() === destRoot.toLowerCase();
      if (sameDir && mode === "move") {
        // Already in place: report it as skipped instead of a fake successful move.
        results.push({ ok: true, src, dest: src, skipped: "same-dir" });
        continue;
      }
      const dest = await uniqueDest(destRoot, path.basename(src));
      if (sameDir && mode === "copy") {
        // uniqueDest always picked a free name, but a case-only difference on Windows can
        // still resolve to the source itself; never let a copy overwrite its own origin.
        if (dest.toLowerCase() === src.toLowerCase()) {
          results.push({ ok: true, src, dest: src, skipped: "same-dir" });
          continue;
        }
      }
      if (mode === "move") {
        try {
          await fsp.rename(src, dest);
        } catch (err) {
          // rename cannot cross volumes (EXDEV): fall back to copy + delete so cut/paste
          // works between drives (C: → L:, network drives, USB sticks).
          if (err?.code !== "EXDEV") throw err;
          await fsp.cp(src, dest, { recursive: true, errorOnExist: false, force: false });
          await fsp.rm(src, { recursive: true, force: false });
        }
      } else {
        await fsp.cp(src, dest, { recursive: true, errorOnExist: false, force: false });
      }
      invalidatePath(src);
      invalidatePath(dest);
      results.push({ ok: true, src, dest });
    } catch (err) {
      results.push({ ok: false, src, error: friendlyFsError(err, src).message });
    }
    onProgress?.({ kind: mode, done: index, total: paths.length, current: src });
  }
  return results;
}

/** Deleting never bypasses the Recycle Bin. */
export async function trashPaths(paths, shell, onProgress) {
  const results = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    onProgress?.({ kind: "trash", done: i, total: paths.length, current: p });
    try {
      await shell.trashItem(p);
      invalidatePath(p);
      results.push({ ok: true, path: p });
    } catch (err) {
      results.push({ ok: false, path: p, error: friendlyFsError(err, p).message });
    }
    onProgress?.({ kind: "trash", done: i + 1, total: paths.length, current: p });
  }
  return results;
}

/**
 * Permanent delete, only used as an explicit fallback when the Recycle Bin is not
 * available (network drives / NAS have no trash). Always confirm in the UI first.
 */
export async function deletePaths(paths, onProgress) {
  const results = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    onProgress?.({ kind: "delete", done: i, total: paths.length, current: p });
    try {
      await fsp.rm(p, { recursive: true, force: false });
      invalidatePath(p);
      results.push({ ok: true, path: p });
    } catch (err) {
      results.push({ ok: false, path: p, error: friendlyFsError(err, p).message });
    }
    onProgress?.({ kind: "delete", done: i + 1, total: paths.length, current: p });
  }
  return results;
}

export async function hashFile(target, algorithm = "sha256") {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algorithm);
    const stream = fs.createReadStream(target);
    stream.on("data", (c) => h.update(c));
    stream.on("error", reject);
    stream.on("end", () => resolve(h.digest("hex")));
  });
}

const TEXT_MAX = 400_000;

function decodeText(buf) {
  // BOM detection
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(buf.subarray(2));
  }
  // Try UTF-8 strict
  const tryDecode = (label) => {
    try {
      return new TextDecoder(label, { fatal: true }).decode(buf);
    } catch {
      return null;
    }
  };
  let text = tryDecode("utf-8");
  if (text !== null) return text;
  text = tryDecode("shift_jis");
  if (text !== null) return text;
  text = tryDecode("euc-jp");
  if (text !== null) return text;
  // Fallback: lossy utf-8
  return new TextDecoder("utf-8").decode(buf);
}

export async function readTextFile(target, options = {}) {
  // Notebooks embed base64 outputs and are often larger than 400 KB: callers can ask
  // for a bigger cap. 64 MB is the hard limit so a giant file can never fill the RAM.
  const max = Math.max(1, Math.min(Number(options?.max) || TEXT_MAX, 64 * 1024 * 1024));
  const stat = await fsp.stat(target);
  if (stat.size > max) {
    const handle = await fsp.open(target, "r");
    try {
      const buf = Buffer.alloc(max);
      await handle.read(buf, 0, max, 0);
      const sample = buf.subarray(0, 4096);
      if (sample.includes(0)) throw new Error("バイナリファイルのためテキスト表示できません");
      return { text: decodeText(buf), truncated: true, size: stat.size };
    } finally {
      await handle.close();
    }
  }
  const buf = await fsp.readFile(target);
  const sample = buf.subarray(0, 4096);
  if (sample.includes(0)) throw new Error("バイナリファイルのためテキスト表示できません");
  return { text: decodeText(buf), truncated: false, size: stat.size };
}

export { isTextPreviewable, mapPool, friendlyFsError };
