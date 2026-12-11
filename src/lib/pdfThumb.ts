// PDF first-page thumbnails. Windows does not always have a PDF thumbnail
// provider, so the Shell source comes up empty on some machines. pdf.js runs
// in the renderer instead and draws page 1 to a small JPEG, which works
// everywhere the PDF preview itself works.
// pdf.js is large (the worker module alone is ~1.3 MB). Importing it statically
// pulled it into the main bundle and parsed it at startup, which inflated memory
// and load time for everyone, even users who never open a PDF. Load it on demand
// instead, so the cost only happens when a PDF thumbnail is actually rendered.
let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  if (pdfjsPromise) return pdfjsPromise;
  pdfjsPromise = (async () => {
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
  return pdfjsPromise;
}

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
// Each entry is a JPEG data URL (tens of KB) and the source PDF stays open while
// it renders. Keep only the tiles that were seen recently.
const CACHE_MAX = 80;
// A damaged PDF must not keep a tile empty forever: give up and let the Shell try.
const RENDER_TIMEOUT = 8000;

async function render(fileUrl: string, px: number): Promise<string> {
  const res = await fetch(fileUrl);
  if (!res.ok) throw new Error("PDFを読み込めませんでした");
  const data = new Uint8Array(await res.arrayBuffer());
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // Two pixels per CSS pixel keeps the tile sharp on high-DPI screens.
    const scale = Math.min(3, (px * 2) / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("PDFの描画に失敗しました");
    // PDF pages are white; a transparent background would show the tile colour.
    await page.render({ canvas, canvasContext: ctx, viewport, background: "#ffffff" }).promise;
    page.cleanup();
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    void task.destroy();
  }
}

/** Cached first-page preview of a PDF, as a data URL. */
export function pdfThumb(fileUrl: string, key: string, px: number): Promise<string> {
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  let req = inflight.get(key);
  if (!req) {
    req = Promise.race([
      render(fileUrl, px),
      new Promise<string>((_, reject) => {
        window.setTimeout(() => reject(new Error("PDFの描画がタイムアウトしました")), RENDER_TIMEOUT);
      }),
    ])
      .then((url) => {
        cache.set(key, url);
        while (cache.size > CACHE_MAX) {
          const oldest = cache.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
        return url;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, req);
  }
  return req;
}
