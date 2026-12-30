// Background indexer: walks permitted roots and batches rows into SQLite.
// The walk runs in the Rust helper (native/aifs-core scan) when it is available, so the
// Electron main process only writes rows instead of calling readdir/stat per entry.
// Falls back to the JavaScript walk when Rust is missing or the helper fails.
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { kindOf, extOf } from "./kinds.mjs";
import { SKIP_INDEX_DIRS, nativeCorePath } from "./fs-service.mjs";

/** Native walk. Resolves null when the helper cannot be used, so the JS walk runs. */
function scanNative(nativeExe, db, root, { maxFiles, depth, onProgress, signal }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(nativeExe, ["scan", root, String(maxFiles), String(depth)], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve(null);
      return;
    }
    let batch = [];
    let indexed = 0;
    let dirs = 0;
    let partial = "";
    let cancelled = false;
    const flush = () => {
      if (!batch.length) return;
      db.upsertFiles(batch);
      batch = [];
    };
    const onAbort = () => {
      cancelled = true;
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    const handleLine = (line) => {
      const text = line.trim();
      if (!text) return;
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        return;
      }
      if (obj.progress) {
        indexed = obj.progress.indexed ?? indexed;
        dirs = obj.progress.dirs ?? dirs;
        flush();
        onProgress?.({ root, indexed, dirs });
        return;
      }
      if (typeof obj.path !== "string") return;
      const name = String(obj.name || path.basename(obj.path));
      batch.push({
        path: obj.path,
        name,
        dir: String(obj.dir || path.dirname(obj.path)),
        ext: extOf(name),
        kind: kindOf(name, false),
        size: Number(obj.size) || 0,
        mtime: Math.round(Number(obj.mtime) || 0),
        ctime: Math.round(Number(obj.ctime) || 0),
      });
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      partial += chunk;
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() || "";
      for (const line of lines) handleLine(line);
    });
    let settled = false;
    const finish = (failed) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      if (partial.trim()) handleLine(partial);
      // Helper failed before producing any row: let the JS walker handle this root.
      if (failed && !cancelled && indexed === 0 && batch.length === 0) {
        resolve(null);
        return;
      }
      flush();
      db.recordScan(root, indexed);
      db.persistNow();
      onProgress?.({ root, indexed, dirs, done: true });
      resolve({ root, indexed, dirs, cancelled });
    };
    child.on("error", () => finish(true));
    child.on("close", (code) => finish(cancelled ? false : code !== 0));
  });
}

export async function scanRoot(db, root, { maxFiles = 200_000, depth = 24, onProgress, signal } = {}) {
  const nativeExe = nativeCorePath();
  if (nativeExe) {
    const res = await scanNative(nativeExe, db, root, { maxFiles, depth, onProgress, signal });
    if (res) return res;
  }

  let visited = 0;
  let dirs = 0;
  let batch = [];
  let cancelled = false;

  const flush = () => {
    if (!batch.length) return;
    db.upsertFiles(batch);
    batch = [];
  };

  const walk = async (dir, level) => {
    if (cancelled || level > depth || visited >= maxFiles) return;
    if (signal?.aborted) {
      cancelled = true;
      return;
    }
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // permission denied / network hiccup: skip this branch only
    }
    dirs++;
    const subdirs = [];
    const files = [];
    for (const d of dirents) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (SKIP_INDEX_DIRS.has(d.name.toLowerCase())) continue;
        if (d.name.startsWith(".") && d.name !== ".") continue;
        subdirs.push(full);
        continue;
      }
      if (d.isFile()) files.push(d.name);
    }
    // Stat the files of one folder in parallel: a sequential await per file made big
    // scans (thousands of files in one folder) mostly wait on one stat at a time.
    for (let i = 0; i < files.length; i += 64) {
      if (visited >= maxFiles || cancelled) break;
      const chunk = files.slice(i, i + 64);
      const rows = await Promise.all(
        chunk.map(async (name) => {
          const full = path.join(dir, name);
          try {
            const st = await fsp.stat(full);
            return {
              path: full,
              name,
              dir,
              ext: extOf(name),
              kind: kindOf(name, false),
              size: st.size,
              mtime: Math.round(st.mtimeMs),
              ctime: Math.round(st.birthtimeMs || st.ctimeMs),
            };
          } catch {
            return null;
          }
        }),
      );
      for (const row of rows) {
        if (visited >= maxFiles || cancelled) break;
        if (!row) continue;
        batch.push(row);
        visited++;
      }
      if (batch.length >= 500) {
        flush();
        onProgress?.({ root, indexed: visited, dirs });
        // Yield so IPC and the UI stay responsive during a 100k-file scan.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    for (const sub of subdirs) {
      if (visited >= maxFiles || cancelled) break;
      await walk(sub, level + 1);
    }
  };

  await walk(root, 0);
  flush();
  db.recordScan(root, visited);
  db.persistNow();
  onProgress?.({ root, indexed: visited, dirs, done: true });
  return { root, indexed: visited, dirs, cancelled };
}
