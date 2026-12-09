// Real-file end-to-end check, executed inside Electron (main process) so that
// nativeImage thumbnails and the real Windows Recycle Bin are exercised:
//
//   npx electron scripts/e2e-real.mjs
//
// It copies a handful of the user's actual images/videos into a temp sandbox,
// then verifies listing, paging, shell thumbnails, video thumbnails, search,
// workspace merging, copy/move/undo/redo and Recycle Bin deletion.
import { app, nativeImage, shell } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StudioDb } from "../electron/services/db.mjs";
import * as fsSvc from "../electron/services/fs-service.mjs";
import { ThumbnailService } from "../electron/services/thumbnails.mjs";
import { scanRoot } from "../electron/services/indexer.mjs";
import {
  executePlanned, planOperations, redoOperation, undoOperation,
} from "../electron/services/operations.mjs";

const results = [];
let failures = 0;
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

async function findMedia() {
  const home = os.homedir();
  const roots = [
    path.join(home, "Pictures"),
    path.join(home, "Downloads"),
    path.join(home, "Videos"),
    path.join(home, "Desktop"),
  ];
  const images = [];
  const videos = [];
  const imageExt = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"]);
  const videoExt = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi"]);
  const walk = async (dir, depth) => {
    if (depth > 3 || images.length >= 12 || videos.length >= 3) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (images.length >= 12 && videos.length >= 3) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full, depth + 1);
      } else {
        const ext = path.extname(e.name).toLowerCase();
        if (imageExt.has(ext) && images.length < 12) images.push(full);
        else if (videoExt.has(ext) && videos.length < 3) videos.push(full);
      }
    }
  };
  for (const r of roots) await walk(r, 0);
  return { images, videos, home };
}

app.whenReady().then(async () => {
  const sandbox = await fsp.mkdtemp(path.join(app.getPath("temp"), "afs-e2e-"));
  const rootA = path.join(sandbox, "Shoot_A");
  const rootB = path.join(sandbox, "Shoot_B");
  const cacheDir = path.join(sandbox, "thumbs");
  await fsp.mkdir(rootA, { recursive: true });
  await fsp.mkdir(rootB, { recursive: true });
  await fsp.mkdir(cacheDir, { recursive: true });

  let db;
  try {
    const media = await findMedia();
    check("real media found", media.images.length >= 2, `${media.images.length} images / ${media.videos.length} videos`);
    if (!media.images.length) throw new Error("no real images to test with");

    // ---- fixtures: real files, copied (originals untouched) -----------------
    const aFiles = [];
    for (const [i, src] of media.images.slice(0, 5).entries()) {
      const dest = path.join(rootA, `${String(i + 1).padStart(2, "0")}_${path.basename(src)}`);
      await fsp.copyFile(src, dest);
      aFiles.push(dest);
    }
    let videoCopy = null;
    if (media.videos.length) {
      videoCopy = path.join(rootA, `clip_${path.basename(media.videos[0])}`);
      await fsp.copyFile(media.videos[0], videoCopy);
    }
    const bFile = path.join(rootB, `other_${path.basename(media.images[1])}`);
    await fsp.copyFile(media.images[1], bFile);
    await fsp.writeFile(path.join(rootA, "notes.txt"), "AI File Studio E2E\n二行目\n", "utf8");

    // ---- listing + paging ---------------------------------------------------
    const full = await fsSvc.listFolder(rootA, { limit: 500, sort: "name", order: "asc" });
    check("listFolder total", full.total === aFiles.length + (videoCopy ? 2 : 1), `${full.total} entries`);
    const page1 = await fsSvc.listFolder(rootA, { offset: 0, limit: 2, sort: "name" });
    const page2 = await fsSvc.listFolder(rootA, { offset: 2, limit: 2, sort: "name" });
    check("paging hasMore", page1.hasMore === true && page1.entries.length === 2 && page2.offset === 2);
    check("paging no overlap", !page2.entries.some((e) => page1.entries.some((p) => p.path === e.path)));
    check("name sort is natural", full.entries.every((e, i, arr) => i === 0 || arr[i - 1].name.localeCompare(e.name, "ja", { numeric: true }) <= 0));
    const dirSort = await fsSvc.listFolder(rootA, { limit: 500, sort: "date", order: "desc" });
    check("date sort returns metadata", dirSort.entries.every((e) => typeof e.mtime === "number" && e.mtime > 0));
    const statOneFile = (await fsSvc.statPaths([aFiles[0]]))[0];
    check("statPaths", statOneFile && statOneFile.size > 0 && statOneFile.kind === "image");

    // ---- shell thumbnails ---------------------------------------------------
    const thumbs = new ThumbnailService(cacheDir);
    await thumbs.ensureDir();
    let imageThumbOk = 0;
    for (const f of aFiles.slice(0, 4)) {
      const st = await fsp.stat(f);
      try {
        const t = await thumbs.get(f, { mtime: st.mtimeMs, size: st.size, px: 320 });
        const ts = await fsp.stat(t.path);
        if (ts.size > 500) imageThumbOk++;
      } catch (err) {
        console.log("  thumb error", path.basename(f), err.message);
      }
    }
    check("shell thumbnails for real images", imageThumbOk >= 2, `${imageThumbOk}/4 generated`);
    const cached = await thumbs.get(aFiles[0], { mtime: (await fsp.stat(aFiles[0])).mtimeMs, size: (await fsp.stat(aFiles[0])).size, px: 320 });
    check("thumbnail disk cache hit", cached.cached === true);

    let videoThumbOk = false;
    if (videoCopy) {
      const st = await fsp.stat(videoCopy);
      try {
        const t = await thumbs.get(videoCopy, { mtime: st.mtimeMs, size: st.size, px: 256 });
        videoThumbOk = (await fsp.stat(t.path)).size > 500;
      } catch (err) {
        console.log("  video thumb error", err.message);
      }
      check("video frame thumbnail", videoThumbOk, path.basename(videoCopy));
      const decoded = nativeImage.createFromPath(aFiles[0]);
      check("nativeImage decodes real photo", !decoded.isEmpty(), JSON.stringify(decoded.getSize()));
    }

    // ---- thumbnail concurrency cap -----------------------------------------
    const before = thumbs.active;
    await Promise.all(aFiles.slice(0, 4).map((f) => thumbs.get(f, { px: 128 }).catch(() => null)));
    check("thumbnail queue stays bounded", thumbs.active <= thumbs.maxActive && before <= 4, `active=${thumbs.active}`);

    // ---- text / hash --------------------------------------------------------
    const text = await fsSvc.readTextFile(path.join(rootA, "notes.txt"));
    check("readTextFile", text.text.includes("E2E") && !text.truncated);
    const hash1 = await fsSvc.hashFile(aFiles[0]);
    const hash2 = await fsSvc.hashFile(path.join(rootB, `other_${path.basename(media.images[1])}`));
    check("sha256 works", hash1.length === 64 && hash2.length === 64);

    // ---- index + workspace merge -------------------------------------------
    db = await new StudioDb(path.join(sandbox, "index.sqlite")).init();
    const scanA = await scanRoot(db, rootA, { maxFiles: 5000, onProgress: () => {} });
    const scanB = await scanRoot(db, rootB, { maxFiles: 5000, onProgress: () => {} });
    check("index scan", scanA.indexed + scanB.indexed >= 6, `A=${scanA.indexed} B=${scanB.indexed}`);
    const search = db.search({ roots: [rootA, rootB], limit: 100 });
    check("indexed search across roots", search.length >= 6, `${search.length} rows`);
    const merged = await fsSvc.listRoots([rootA, rootB], { limit: 100 });
    check("workspace merge", merged.total >= 8 && merged.entries.filter((e) => e.root).length === merged.total);
    check("workspace keeps both roots", new Set(merged.entries.map((e) => e.root)).size === 2);

    // ---- copy / collision / move ------------------------------------------
    const copyDest = path.join(rootB, "Copied");
    await fsp.mkdir(copyDest);
    const [cp1] = await fsSvc.transferPaths([aFiles[0]], copyDest, "copy");
    const [cp2] = await fsSvc.transferPaths([aFiles[0]], copyDest, "copy");
    check("copy keeps original", cp1.ok && fs.existsSync(aFiles[0]));
    check("copy collision renamed", cp2.ok && cp2.dest !== cp1.dest, cp2.dest ? path.basename(cp2.dest) : "");
    const moveDest = path.join(rootB, "Moved");
    await fsp.mkdir(moveDest);
    const [mv] = await fsSvc.transferPaths([aFiles[4]], moveDest, "move");
    check("move relocates file", mv.ok && !fs.existsSync(aFiles[4]) && fs.existsSync(mv.dest));

    // ---- AI organization plan: create folder + move, then undo/redo --------
    const planRoot = path.join(sandbox, "PlanRoot");
    await fsp.mkdir(planRoot);
    const p1 = path.join(planRoot, "a.png");
    const p2 = path.join(planRoot, "b.mp4");
    await fsp.copyFile(media.images[0], p1);
    if (videoCopy) await fsp.copyFile(videoCopy, p2);
    else await fsp.copyFile(media.images[2], p2);
    const planned = await planOperations(
      [
        { type: "create_folder", destination: path.join(planRoot, "01_Images") },
        { type: "move", source: p1, destination: path.join(planRoot, "01_Images", "a.png") },
        { type: "copy", source: path.join(planRoot, "b.mp4"), destination: path.join(planRoot, "02_Video", "b.mp4") },
        { type: "delete", source: p2 },
      ],
      { allowedRoots: [planRoot] },
    );
    check("plan validated", planned.every((p) => p.ok), planned.map((p) => p.type).join(","));
    check("delete downgraded to trash", planned.some((p) => p.type === "trash" && p.downgraded));
    const out = await executePlanned(planned, { shell, db });
    check("execute create+move+copy", out.failCount === 0, JSON.stringify(out.results.map((r) => `${r.type}:${r.ok}`)));
    check("moved file exists", fs.existsSync(path.join(planRoot, "01_Images", "a.png")));
    const undo = await undoOperation(db, out.entry, { allowedRoots: [planRoot] });
    check("undo restores moved file", fs.existsSync(p1) && !fs.existsSync(path.join(planRoot, "01_Images", "a.png")), `undone=${undo.undone}`);
    const redo = await redoOperation(db, db.listOperations(10).find((o) => o.id === out.entry.id), { allowedRoots: [planRoot] });
    check("redo re-applies move", fs.existsSync(path.join(planRoot, "01_Images", "a.png")) && redo.redone >= 1, `redone=${redo.redone}`);

    // ---- out-of-root guard --------------------------------------------------
    let blocked = false;
    try {
      await planOperations([{ type: "move", source: p1, destination: "C:\\Windows\\Temp\\x.png" }], { allowedRoots: [planRoot] });
      const bad = await planOperations([{ type: "move", source: p1, destination: "C:\\Windows\\Temp\\x.png" }], { allowedRoots: [planRoot] });
      blocked = bad[0]?.ok === false;
    } catch {
      blocked = true;
    }
    check("outside-root operation blocked", blocked);

    // ---- Recycle Bin --------------------------------------------------------
    const doomed = path.join(sandbox, `trash_me_${Date.now()}.png`);
    await fsp.copyFile(media.images[0], doomed);
    await shell.trashItem(doomed);
    check("trashItem sent file to Recycle Bin", !fs.existsSync(doomed));

    // ---- read-only source untouched ----------------------------------------
    check("original source files untouched", media.images.slice(0, 5).every((p) => fs.existsSync(p)));

    db.persistNow();
  } catch (err) {
    console.error("E2E aborted:", err);
    failures++;
  } finally {
    try {
      db?.close?.();
    } catch {
      /* ignore */
    }
    await fsp.rm(sandbox, { recursive: true, force: true }).catch(() => {});
    console.log(`\n${failures ? "E2E FAILED" : "E2E OK"} — ${results.length - failures}/${results.length} checks`);
    // Give stdout a tick to flush before quitting.
    setTimeout(() => app.exit(failures ? 1 : 0), 150);
  }
});
