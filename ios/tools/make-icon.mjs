// App Store / TestFlight 用アイコン(1024x1024, アルファ無し)を生成する。
// 外部ライブラリ不要: 手続き的に描画して PNG を自前でエンコードする。
//   node ios/tools/make-icon.mjs
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const SIZE = 1024;
const SS = 3; // 3x3 スーパーサンプリングでアンチエイリアス

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;

function roundRect(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - (hw - r);
  const dy = Math.abs(y - cy) - (hh - r);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - r <= 0;
}

function star(x, y, cx, cy, r) {
  const dx = Math.abs(x - cx);
  const dy = Math.abs(y - cy);
  return Math.sqrt(dx) + Math.sqrt(dy) <= Math.sqrt(r);
}

// 背景: 左上から右下への青→藍のグラデーション + 左上の淡い光
function background(x, y) {
  const t = clamp01((x / SIZE) * 0.45 + (y / SIZE) * 0.55);
  let r = mix(0x2f, 0x3b, t);
  let g = mix(0x7a, 0x2a, t);
  let b = mix(0xff, 0xd6, t);
  const d = Math.hypot(x - SIZE * 0.22, y - SIZE * 0.16) / (SIZE * 0.9);
  const glow = Math.max(0, 1 - d) ** 2 * 0.35;
  r = mix(r, 255, glow);
  g = mix(g, 255, glow);
  b = mix(b, 255, glow);
  return [r, g, b];
}

function sample(x, y) {
  let [r, g, b] = background(x, y);

  // フォルダ本体 + タブ
  const inBody = roundRect(x, y, 512, 566, 292, 196, 52);
  const inTab = roundRect(x, y, 392, 372, 152, 62, 44);
  if (inBody || inTab) {
    // 白いフォルダに僅かな縦グラデーション
    const t = clamp01((y - 330) / 460);
    r = mix(255, 232, t);
    g = mix(255, 238, t);
    b = mix(255, 250, t);
  }

  // フォルダ前面の切れ込み(本体上部を少し暗く)
  if (inBody && y < 470) {
    r = 0xcf; g = 0xd9; b = 0xf2;
  }

  // AI のきらめき
  if (star(x, y, 748, 300, 96) || star(x, y, 636, 244, 44)) {
    r = 255; g = 246; b = 196;
  }
  return [r, g, b];
}

const raw = Buffer.alloc((SIZE * 3 + 1) * SIZE);
for (let py = 0; py < SIZE; py++) {
  const rowStart = py * (SIZE * 3 + 1);
  raw[rowStart] = 0; // filter: none
  for (let px = 0; px < SIZE; px++) {
    let r = 0, g = 0, b = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const c = sample(px + (sx + 0.5) / SS, py + (sy + 0.5) / SS);
        r += c[0]; g += c[1]; b += c[2];
      }
    }
    const n = SS * SS;
    const o = rowStart + 1 + px * 3;
    raw[o] = Math.round(r / n);
    raw[o + 1] = Math.round(g / n);
    raw[o + 2] = Math.round(b / n);
  }
}

// --- PNG エンコード ---
const table = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 2;  // RGB (アルファ無し)
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const out = resolve(process.argv[2] ?? "ios/AIFileStudio/Assets.xcassets/AppIcon.appiconset/icon-1024.png");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log(`wrote ${out} (${png.length} bytes)`);
