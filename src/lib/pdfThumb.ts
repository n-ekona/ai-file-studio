// PDF first-page thumbnails. Windows does not always have a PDF thumbnail
// provider, so the Shell source comes up empty on some machines. pdf.js runs
// in the renderer instead and draws page 1 to a small JPEG, which works
// everywhere the PDF preview itself works.
// pdf.js is large (the worker module alone is ~1.3 MB). Importing it statically
// pulled it into the main bundle and parsed it at startup, which inflated memory
// and load time for everyone, even users who never open a PDF. Load it on demand
// instead, so the cost only happens when a PDF thumbnail is actually rendered.
//
// pdf.js 6.x uses newer JavaScript built-ins than Electron 35's Chromium (134)
// provides (Math.sumPrecise, the Uint8Array base64/hex helpers and
// Map.getOrInsertComputed). Without them every render threw a TypeError and no
// PDF thumbnail ever appeared. Small fallbacks are installed before the import.
let polyfilled = false;

type SumPrecise = (items: Iterable<number>) => number;

function installPdfPolyfills() {
  if (polyfilled) return;
  polyfilled = true;

  const math = Math as unknown as { sumPrecise?: SumPrecise };
  if (typeof math.sumPrecise !== "function") {
    math.sumPrecise = (items) => {
      let sum = 0;
      let comp = 0;
      for (const value of items) {
        const x = Number(value);
        if (!Number.isFinite(x)) return x;
        const t = sum + x;
        // Neumaier summation: keeps the low bits that plain addition drops.
        if (Math.abs(sum) >= Math.abs(x)) comp += sum - t + x;
        else comp += x - t + sum;
        sum = t;
      }
      return sum + comp;
    };
  }

  const u8 = Uint8Array.prototype as unknown as Record<string, unknown>;
  if (typeof u8.toHex !== "function") {
    Object.defineProperty(u8, "toHex", {
      value: function toHex(this: Uint8Array) {
        let out = "";
        for (let i = 0; i < this.length; i++) out += (this[i] & 255).toString(16).padStart(2, "0");
        return out;
      },
      writable: true,
      configurable: true,
    });
  }
  if (typeof u8.toBase64 !== "function") {
    Object.defineProperty(u8, "toBase64", {
      value: function toBase64(this: Uint8Array, options?: { alphabet?: string; omitPadding?: boolean }) {
        let bin = "";
        for (let i = 0; i < this.length; i += 0x8000) {
          bin += String.fromCharCode(...this.subarray(i, i + 0x8000));
        }
        let out = btoa(bin);
        if (options?.alphabet === "base64url") out = out.replace(/\+/g, "-").replace(/\//g, "_");
        if (options?.omitPadding) out = out.replace(/=+$/, "");
        return out;
      },
      writable: true,
      configurable: true,
    });
  }
  const u8ctor = Uint8Array as unknown as Record<string, unknown>;
  if (typeof u8ctor.fromBase64 !== "function") {
    Object.defineProperty(u8ctor, "fromBase64", {
      value: function fromBase64(text: string, options?: { alphabet?: string }) {
        let s = String(text).replace(/\s+/g, "");
        if (options?.alphabet === "base64url") s = s.replace(/-/g, "+").replace(/_/g, "/");
        while (s.length % 4) s += "=";
        const bin = atob(s);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
      },
      writable: true,
      configurable: true,
    });
  }
  if (typeof u8ctor.fromHex !== "function") {
    Object.defineProperty(u8ctor, "fromHex", {
      value: function fromHex(text: string) {
        const s = String(text);
        const bytes = new Uint8Array(Math.floor(s.length / 2));
        for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
        return bytes;
      },
      writable: true,
      configurable: true,
    });
  }

  // Proposal "Map.getOrInsert" / "Map.getOrInsertComputed" (Map and WeakMap).
  interface MapLike {
    has(key: unknown): boolean;
    get(key: unknown): unknown;
    set(key: unknown, value: unknown): unknown;
  }
  for (const Ctor of [Map, WeakMap]) {
    const proto = Ctor.prototype as unknown as Record<string, unknown>;
    if (typeof proto.getOrInsert !== "function") {
      Object.defineProperty(proto, "getOrInsert", {
        value: function getOrInsert(this: MapLike, key: unknown, value: unknown) {
          if (this.has(key)) return this.get(key);
          this.set(key, value);
          return value;
        },
        writable: true,
        configurable: true,
      });
    }
    if (typeof proto.getOrInsertComputed !== "function") {
      Object.defineProperty(proto, "getOrInsertComputed", {
        value: function getOrInsertComputed(this: MapLike, key: unknown, callback: (key: unknown) => unknown) {
          if (this.has(key)) return this.get(key);
          const value = callback(key);
          this.set(key, value);
          return value;
        },
        writable: true,
        configurable: true,
      });
    }
  }
}

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  if (pdfjsPromise) return pdfjsPromise;
  installPdfPolyfills();
  const pending = (async () => {
    const [pdfjs, worker] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs"),
    ]);
    // The packaged app loads the page from file://, and Chromium refuses to start
    // a worker from a file:// URL. Handing pdf.js its worker code as a normal
    // module makes it run on the main thread instead, so no worker is created.
    (globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    pdfjs.GlobalWorkerOptions.workerSrc = "";
    return pdfjs;
  })();
  pdfjsPromise = pending;
  // A failed chunk load must not poison every later attempt until a full reload.
  pending.catch(() => {
    if (pdfjsPromise === pending) pdfjsPromise = null;
  });
  return pending;
}

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
// Each entry is a JPEG data URL (tens of KB) and the source PDF stays open while
// it renders. Keep only the tiles that were seen recently.
const CACHE_MAX = 60;
// A damaged PDF must not keep a tile empty forever: give up and let the Shell try.
const RENDER_TIMEOUT = 20000;

// A folder can show dozens of PDFs in one frame. Parsing and drawing all of
// them at once spikes the CPU and holds several documents in memory together,
// so only a few renders run at a time and the rest wait in a short queue.
// Tiles that scroll out of view cancel their request and leave the queue.
const MAX_PARALLEL = 2;
let running = 0;
const waiting: Array<() => void> = [];

function abortError() {
  return new DOMException("Aborted", "AbortError");
}

function acquire(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const begin = () => {
      running++;
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      const i = waiting.indexOf(begin);
      if (i >= 0) waiting.splice(i, 1);
      reject(abortError());
    };
    if (running < MAX_PARALLEL) {
      begin();
    } else {
      waiting.push(begin);
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function release() {
  running--;
  const next = waiting.shift();
  if (next) next();
}

async function render(fileUrl: string, px: number, signal: AbortSignal): Promise<string> {
  const res = await fetch(fileUrl, { signal });
  if (!res.ok) throw new Error("PDFを読み込めませんでした");
  const data = new Uint8Array(await res.arrayBuffer());
  if (signal.aborted) throw abortError();
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    if (signal.aborted) throw abortError();
    // Only the first page is read and drawn. The rest of the document is never
    // rendered, so a long file costs the same as a one-page file here.
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // Size the canvas to the screen density instead of a fixed 2x: on a normal
    // display that is 4x fewer pixels to draw and to encode.
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const scale = Math.min(3, (px * dpr) / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("PDFの描画に失敗しました");
    // PDF pages are white; a transparent background would show the tile colour.
    const renderTask = page.render({ canvas, canvasContext: ctx, viewport, background: "#ffffff" });
    const onAbort = () => {
      try {
        renderTask.cancel();
      } catch {
        /* already finished */
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await renderTask.promise;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    page.cleanup();
    // WebP keeps the same look at a smaller size than JPEG; Chromium writes it
    // straight from the canvas. Old engines fall back to a lighter JPEG.
    const url = canvas.toDataURL("image/webp", 0.72);
    return url.startsWith("data:image/webp") ? url : canvas.toDataURL("image/jpeg", 0.68);
  } finally {
    void task.destroy();
  }
}

/** Cached first-page preview of a PDF, as a data URL. */
export function pdfThumb(fileUrl: string, key: string, px: number, signal?: AbortSignal): Promise<string> {
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const shared = inflight.get(key);
  if (shared) return shared;

  const ctrl = new AbortController();
  const link = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) return Promise.reject(abortError());
    signal.addEventListener("abort", link, { once: true });
  }
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, RENDER_TIMEOUT);

  const req = (async () => {
    await acquire(ctrl.signal);
    try {
      return await render(fileUrl, px, ctrl.signal);
    } catch (err) {
      if (timedOut) throw new Error("PDFの描画がタイムアウトしました");
      throw err;
    } finally {
      release();
    }
  })()
    .then((url) => {
      cache.set(key, url);
      while (cache.size > CACHE_MAX) {
        const oldest = cache.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return url;
    })
    .finally(() => {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", link);
      if (inflight.get(key) === req) inflight.delete(key);
    });
  inflight.set(key, req);
  return req;
}
