// Safe filesystem operations. Every mutation an AI proposes goes through validation here:
// path containment, existence, permissions, collisions — and delete is always trash.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { createFolder, invalidatePath, renamePath, transferPaths } from "./fs-service.mjs";

export function normalizePath(p) {
  return path.normalize(path.resolve(String(p))).replace(/[\\/]+$/, "");
}

/** Case-insensitive containment check that also blocks `..` traversal. */
export function isInside(child, parent) {
  const a = normalizePath(child).toLowerCase();
  const b = normalizePath(parent).toLowerCase();
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}

export function assertAllowed(target, allowedRoots, { write = true } = {}) {
  if (!allowedRoots?.length) {
    throw new Error("操作が許可されたフォルダがありません。ワークスペースにフォルダを追加してください。");
  }
  const p = normalizePath(target);
  const ok = allowedRoots.some((root) => isInside(p, root));
  if (!ok) {
    throw new Error(
      `許可されていない場所です: ${p}\nAIはワークスペースに登録されたフォルダの中だけを操作できます。`,
    );
  }
  if (write && p === normalizePath(path.parse(p).root)) throw new Error("ドライブ直下は操作できません");
  return p;
}

/**
 * Network drives, NAS shares and some removable media have no Recycle Bin, so
 * shell.trashItem fails with a generic "Failed to perform delete operation".
 * Those targets can only be deleted permanently, and only after the user agrees.
 */
export function isNoTrashError(err) {
  const msg = String(err?.message || err || "");
  return /Failed to perform delete operation|SHFileOperation|0x402/i.test(msg);
}

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

function randomId() {
  return crypto.randomUUID();
}

/** Decide whether a destination string means a folder or a full file path. */
async function resolveDestination(dest, sourceName) {
  const p = normalizePath(dest);
  try {
    const st = await fsp.stat(p);
    if (st.isDirectory()) return { dir: p, file: null };
    return { dir: path.dirname(p), file: p };
  } catch {
    if (path.extname(p) === "") return { dir: p, file: null }; // a folder to create
    return { dir: path.dirname(p), file: p };
  }
}

export async function planOperations(ops, { allowedRoots }) {
  const planned = [];
  for (const raw of ops) {
    const type = String(raw.type || "").toLowerCase();
    try {
      if (type === "create_folder" || type === "mkdir") {
        const target = assertAllowed(raw.destination || raw.path || raw.source, allowedRoots);
        planned.push({ ok: true, type: "create_folder", target, reason: raw.reason });
      } else if (type === "move" || type === "copy") {
        const source = assertAllowed(raw.source, allowedRoots);
        const dest = await resolveDestination(raw.destination, path.basename(source));
        assertAllowed(dest.file || dest.dir, allowedRoots);
        planned.push({
          ok: true, type, source,
          destDir: dest.dir,
          destFile: dest.file,
          reason: raw.reason,
          confidence: raw.confidence,
        });
      } else if (type === "rename") {
        const source = assertAllowed(raw.source, allowedRoots);
        const dest = normalizePath(raw.destination);
        assertAllowed(dest, allowedRoots);
        planned.push({ ok: true, type, source, destination: dest, reason: raw.reason });
      } else if (type === "trash" || type === "delete" || type === "remove") {
        const source = assertAllowed(raw.source || raw.path, allowedRoots);
        planned.push({
          ok: true,
          // "delete" from an LLM is downgraded to trash — permanent removal is never automatic.
          type: "trash",
          source,
          reason: raw.reason,
          downgraded: type !== "trash",
        });
      } else {
        planned.push({ ok: false, type, error: `未対応の操作です: ${type}`, raw });
      }
    } catch (err) {
      planned.push({ ok: false, type, error: err.message, raw });
    }
  }
  return planned;
}

export async function executePlanned(planned, { shell, db, title = "AI整理" }) {
  const results = [];
  const undo = [];
  const createdFolders = new Set();

  const ensureDir = async (dir) => {
    if (await exists(dir)) return;
    await fsp.mkdir(dir, { recursive: true });
    createdFolders.add(dir);
    invalidatePath(dir);
  };

  for (const op of planned) {
    if (!op.ok) {
      results.push({ ok: false, type: op.type, error: op.error });
      continue;
    }
    try {
      if (op.type === "create_folder") {
        const target = await createFolder(path.dirname(op.target), path.basename(op.target));
        createdFolders.add(target);
        results.push({ ok: true, type: "create_folder", path: target });
      } else if (op.type === "move" || op.type === "copy") {
        if (!(await exists(op.source))) throw new Error("ファイルが見つかりません");
        await ensureDir(op.destDir);
        const [r] = await transferPaths([op.source], op.destDir, op.type);
        if (!r?.ok) throw new Error(r?.error || "移動できませんでした");
        if (op.type === "move") undo.push({ type: "move", from: r.dest, to: r.src });
        else undo.push({ type: "remove_copy", target: r.dest });
        results.push({ ok: true, type: op.type, from: r.src, to: r.dest });
      } else if (op.type === "rename") {
        if (!(await exists(op.source))) throw new Error("ファイルが見つかりません");
        if (await exists(op.destination)) throw new Error("同じ名前のファイルが既に存在します");
        await fsp.rename(op.source, op.destination);
        invalidatePath(op.source);
        invalidatePath(op.destination);
        undo.push({ type: "rename", from: op.destination, to: op.source });
        results.push({ ok: true, type: "rename", from: op.source, to: op.destination });
      } else if (op.type === "trash") {
        if (!(await exists(op.source))) throw new Error("ファイルが見つかりません");
        try {
          await shell.trashItem(op.source);
        } catch (err) {
          if (isNoTrashError(err)) {
            // Report it so the UI can ask for an explicit permanent delete.
            results.push({
              ok: false,
              type: "trash",
              path: op.source,
              noTrash: true,
              error: "この場所はゴミ箱が使えません（ネットワークドライブなど）。完全削除するか確認してください。",
            });
            continue;
          }
          throw err;
        }
        invalidatePath(op.source);
        // Windows Restore is available from the Recycle Bin; we cannot script it back,
        // so this step is recorded but not undoable inside the app.
        results.push({ ok: true, type: "trash", path: op.source, undoable: false });
      }
    } catch (err) {
      results.push({ ok: false, type: op.type, error: err.message, source: op.source || op.target });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const failCount = results.length - okCount;
  const trashed = results.filter((r) => r.ok && r.type === "trash").length;
  const entry = {
    id: randomId(),
    at: Date.now(),
    kind: "ai",
    title,
    detail: JSON.stringify({
      moved: results.filter((r) => r.ok && r.type === "move").length,
      copied: results.filter((r) => r.ok && r.type === "copy").length,
      renamed: results.filter((r) => r.ok && r.type === "rename").length,
      folders: results.filter((r) => r.ok && r.type === "create_folder").length,
      trashed,
      failed: failCount,
      results,
    }),
    undo: { steps: undo, createdFolders: [...createdFolders], trashed },
  };
  db.addOperation(entry);
  return { results, entry, okCount, failCount };
}

export async function undoOperation(db, op, { allowedRoots }) {
  if (!op) throw new Error("操作が見つかりません");
  if (op.undone) throw new Error("この操作は既に元に戻されています");
  if (!op.undo) throw new Error("この操作は元に戻せません（ゴミ箱からの復元はエクスプローラーを使用してください）");
  const done = [];
  for (const step of [...op.undo.steps].reverse()) {
    try {
      if (step.type === "move") {
        assertAllowed(step.from, allowedRoots);
        assertAllowed(step.to, allowedRoots);
        if (!(await exists(step.from))) continue;
        // The folder may have been removed by the undo of a create_folder step.
        await fsp.mkdir(path.dirname(step.to), { recursive: true });
        const [r] = await transferPaths([step.from], path.dirname(step.to), "move");
        if (r?.ok) done.push(step);
      } else if (step.type === "rename" || step.type === "move_back") {
        assertAllowed(step.from, allowedRoots);
        await fsp.rename(step.from, step.to);
        done.push(step);
      } else if (step.type === "remove_copy") {
        assertAllowed(step.target, allowedRoots);
        await fsp.rm(step.target, { recursive: true, force: true });
        done.push(step);
      }
    } catch (err) {
      done.push({ ...step, error: err.message });
    }
  }
  for (const dir of [...(op.undo.createdFolders || [])].reverse()) {
    try {
      const entries = await fsp.readdir(dir);
      if (!entries.length) await fsp.rmdir(dir);
    } catch {
      /* keep non-empty folders */
    }
  }
  db.markOperationUndone(op.id);
  return { undone: op.undo.steps.length, steps: done };
}

/** Re-apply an operation that was undone (Ctrl+Shift+Z). */
export async function redoOperation(db, op, { allowedRoots }) {
  if (!op) throw new Error("操作が見つかりません");
  if (!op.undone) throw new Error("この操作は元に戻されていません");
  const detail = (() => {
    try {
      return JSON.parse(op.detail || "{}");
    } catch {
      return {};
    }
  })();
  const steps = (detail.results || []).filter((r) => r.ok && r.from && r.to);
  if (!steps.length) throw new Error("この操作はやり直せません");
  let count = 0;
  for (const step of steps) {
    try {
      assertAllowed(step.to, allowedRoots);
      await fsp.mkdir(path.dirname(step.to), { recursive: true });
      if (step.type === "move") {
        const [r] = await transferPaths([step.from], path.dirname(step.to), "move");
        if (r?.ok) count++;
      } else if (step.type === "rename") {
        await fsp.rename(step.from, step.to);
        count++;
      }
    } catch {
      /* keep going: partial redo is better than none */
    }
  }
  db.run("UPDATE operations SET undone = 0 WHERE id = ?", [op.id]);
  return { redone: count, total: steps.length };
}

export async function findDuplicates(db, roots, { minSize = 1024, maxFiles = 30000, onProgress } = {}) {
  const files = db.search({ roots, minSize, limit: maxFiles, orderBy: "size" });
  const bySize = new Map();
  for (const f of files) {
    if (!bySize.has(f.size)) bySize.set(f.size, []);
    bySize.get(f.size).push(f);
  }
  const candidates = [...bySize.values()].filter((g) => g.length > 1).flat();
  const byHash = new Map();
  let processed = 0;
  for (const f of candidates) {
    try {
      const { hashFile } = await import("./fs-service.mjs");
      const hash = await hashFile(f.path);
      if (!byHash.has(hash)) byHash.set(hash, []);
      byHash.get(hash).push(f);
    } catch {
      /* unreadable file: skip */
    }
    processed++;
    if (processed % 25 === 0) onProgress?.({ processed, total: candidates.length });
  }
  return [...byHash.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([hash, group]) => ({ hash, size: group[0].size, paths: group.map((g) => g.path), count: group.length }))
    .sort((a, b) => b.size * (b.count - 1) - a.size * (a.count - 1));
}

export { exists as pathExists, randomId };
