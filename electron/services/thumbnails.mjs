// Thumbnail pipeline. Uses Windows Shell thumbnail providers through
// nativeImage.createThumbnailFromPath, which covers images AND video/PDF first frames,
// then caches the JPEG on disk so repeat visits cost nothing.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { nativeImage } from "electron";

/** Formats we can decode ourselves, so a rewritten file never shows cached pixels. */
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".avif", ".ico"]);

export class ThumbnailService {
  constructor(cacheDir) {
    this.cacheDir = cacheDir;
    this.inflight = new Map();
    this.queue = [];
    this.active = 0;
    this.maxActive = 4;
  }

  async ensureDir() {
    await fsp.mkdir(this.cacheDir, { recursive: true });
  }

  key(filePath, mtime, size, px) {
    return crypto.createHash("sha1").update(`${filePath}|${mtime}|${size}|${px}`).digest("hex");
  }

  fileFor(key) {
    return path.join(this.cacheDir, `${key}.jpg`);
  }

  async get(filePath, { mtime = 0, size = 0, px = 256, force = false } = {}) {
    const key = this.key(filePath, mtime, size, px);
    const cached = this.fileFor(key);
    // A manual reload passes force: the disk file may hold the previous preview when the
    // source was overwritten without changing path/size (e.g. restored with old mtime).
    if (!force) {
      try {
        const st = await fsp.stat(cached);
        if (st.size > 0) return { key, path: cached, cached: true };
      } catch {
        /* not cached yet */
      }
    }
    if (this.inflight.has(key)) return this.inflight.get(key);
    const promise = this.enqueue(() => this.generate(filePath, key, px, size));
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(key);
    }
  }

  enqueue(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.pump();
    });
  }

  pump() {
    while (this.active < this.maxActive && this.queue.length) {
      const job = this.queue.shift();
      this.active++;
      job
        .task()
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  /**
   * Windows keeps its own thumbnail cache keyed by path, so an overwritten image can keep
   * returning the old preview. Decode still images ourselves and only ask the Shell
   * provider for video/PDF covers (where there is no other source for the first frame).
   */
  async imageFromFile(filePath, px, size = 0) {
    // Large images are expensive to fully decode; let the Shell provider (which
    // is native and caches) handle them to keep thumbnail generation light.
    if (size > 2 * 1024 * 1024) {
      try {
        const img = nativeImage.createThumbnailFromPath(filePath, { width: px, height: px });
        if (img && !img.isEmpty()) return img;
      } catch { /* fall through */ }
    }
    if (IMAGE_EXT.has(path.extname(filePath).toLowerCase())) {
      try {
        const img = nativeImage.createFromPath(filePath);
        if (img && !img.isEmpty()) {
          const { width, height } = img.getSize();
          const longest = Math.max(width, height);
          if (longest > px) {
            const scale = px / longest;
            return img.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: "good",
            });
          }
          return img;
        }
      } catch {
        /* unreadable or a format Chromium cannot decode: fall through to the Shell */
      }
    }
    return nativeImage.createThumbnailFromPath(filePath, {
      width: px,
      height: px,
    });
  }

  async generate(filePath, key, px, size = 0) {
    await this.ensureDir();
    const image = await this.imageFromFile(filePath, px, size);
    if (!image || image.isEmpty()) {
      const err = new Error("サムネイルを生成できませんでした");
      err.code = "THUMB_FAILED";
      throw err;
    }
    const dest = this.fileFor(key);
    // 62 is a good trade: the tile is small on screen, and the file stays
    // clear while taking much less space in the cache and in memory.
    const data = image.toJPEG(62);
    await fsp.writeFile(`${dest}.tmp`, data);
    await fsp.rename(`${dest}.tmp`, dest);
    return { key, path: dest, cached: false, width: image.getSize().width };
  }

  async stats() {
    try {
      const files = await fsp.readdir(this.cacheDir);
      let bytes = 0;
      for (const f of files) {
        try {
          bytes += (await fsp.stat(path.join(this.cacheDir, f))).size;
        } catch {
          /* ignore */
        }
      }
      return { count: files.length, bytes, dir: this.cacheDir };
    } catch {
      return { count: 0, bytes: 0, dir: this.cacheDir };
    }
  }

  /** Move every cached thumbnail to a new folder (copy + delete across drives). */
  async relocate(nextDir) {
    const target = path.normalize(path.resolve(String(nextDir || "")));
    if (!target) throw new Error("保存先のパスが不正です");
    await fsp.mkdir(target, { recursive: true });
    if (target.toLowerCase() === this.cacheDir.toLowerCase()) return 0;
    const files = await fsp.readdir(this.cacheDir).catch(() => []);
    let moved = 0;
    for (const f of files) {
      const from = path.join(this.cacheDir, f);
      const to = path.join(target, f);
      try {
        await fsp.rename(from, to);
        moved++;
      } catch {
        try {
          await fsp.copyFile(from, to);
          await fsp.rm(from, { force: true });
          moved++;
        } catch {
          /* keep the file in the old folder when it is locked */
        }
      }
    }
    if (files.length && moved === 0) {
      throw new Error("キャッシュを移動できませんでした（保存先に書き込めません）");
    }
    this.cacheDir = target;
    return moved;
  }

  async clear() {
    const files = await fsp.readdir(this.cacheDir).catch(() => []);
    await Promise.all(files.map((f) => fsp.rm(path.join(this.cacheDir, f), { force: true })));
  }
}

export function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
