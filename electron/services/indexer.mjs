// Background indexer: walks permitted roots in the main process, batches rows into SQLite.
// Never loads file contents; metadata only.
import fsp from "node:fs/promises";
import path from "node:path";
import { kindOf, extOf } from "./kinds.mjs";
import { SKIP_INDEX_DIRS } from "./fs-service.mjs";

export async function scanRoot(db, root, { maxFiles = 200_000, depth = 24, onProgress, signal } = {}) {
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
    for (const d of dirents) {
      if (visited >= maxFiles || cancelled) break;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (SKIP_INDEX_DIRS.has(d.name.toLowerCase())) continue;
        if (d.name.startsWith(".") && d.name !== ".") continue;
        await walk(full, level + 1);
        continue;
      }
      if (!d.isFile()) continue;
      try {
        const st = await fsp.stat(full);
        batch.push({
          path: full,
          name: d.name,
          dir,
          ext: extOf(d.name),
          kind: kindOf(d.name, false),
          size: st.size,
          mtime: Math.round(st.mtimeMs),
          ctime: Math.round(st.birthtimeMs || st.ctimeMs),
        });
      } catch {
        continue;
      }
      visited++;
      if (batch.length >= 500) {
        flush();
        onProgress?.({ root, indexed: visited, dirs });
        // Yield so IPC and the UI stay responsive during a 100k-file scan.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  };

  await walk(root, 0);
  flush();
  db.recordScan(root, visited);
  db.persistNow();
  onProgress?.({ root, indexed: visited, dirs, done: true });
  return { root, indexed: visited, dirs, cancelled };
}
