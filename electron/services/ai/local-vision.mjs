// Local, model-free image facts. Text-only LLMs (for example a small NPU chat model)
// cannot see an image, but real measurements still let them describe composition,
// brightness and orientation instead of guessing from the filename alone.
import fsp from "node:fs/promises";

const hex = (r, g, b) =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;

export async function imageFacts(filePath) {
  try {
    const { nativeImage } = await import("electron");
    const img = nativeImage.createFromPath(filePath);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    if (!width || !height) return null;
    const sample = img.resize({ width: 8, height: 8, quality: "good" });
    const bmp = sample.toBitmap(); // BGRA on Windows.
    if (!bmp?.length) return null;

    const acc = Array.from({ length: 4 }, () => ({ r: 0, g: 0, b: 0, n: 0 }));
    let luma = 0;
    let total = 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 8 + x) * 4;
        if (i + 3 >= bmp.length) continue;
        const b = bmp[i];
        const g = bmp[i + 1];
        const r = bmp[i + 2];
        const q = (y < 4 ? 0 : 2) + (x < 4 ? 0 : 1);
        acc[q].r += r;
        acc[q].g += g;
        acc[q].b += b;
        acc[q].n++;
        luma += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        total++;
      }
    }
    if (!total) return null;
    const avg = acc.reduce((a, c) => ({ r: a.r + c.r, g: a.g + c.g, b: a.b + c.b, n: a.n + c.n }), { r: 0, g: 0, b: 0, n: 0 });
    const quad = (q) => hex(q.r / q.n, q.g / q.n, q.b / q.n);
    return {
      width,
      height,
      aspect: Number((width / height).toFixed(2)),
      avgColor: hex(avg.r / avg.n, avg.g / avg.n, avg.b / avg.n),
      brightness: Number((luma / total / 255).toFixed(2)),
      quadrants: {
        topLeft: quad(acc[0]),
        topRight: quad(acc[1]),
        bottomLeft: quad(acc[2]),
        bottomRight: quad(acc[3]),
      },
    };
  } catch {
    return null;
  }
}

export async function fileSize(filePath) {
  try {
    return (await fsp.stat(filePath)).size;
  } catch {
    return 0;
  }
}
