export const KB = 1024;

export function formatBytes(bytes = 0, digits?: number): string {
  if (!bytes || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let i = 0;
  while (value >= KB && i < units.length - 1) {
    value /= KB;
    i++;
  }
  const fixed = digits ?? (value >= 100 || i === 0 ? 0 : value >= 10 ? 1 : 2);
  return `${value.toFixed(fixed)} ${units[i]}`;
}

export function formatNumber(n = 0): string {
  return n.toLocaleString("ja-JP");
}

export function formatDate(ms?: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const p = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatRelative(ms?: number): string {
  if (!ms) return "—";
  const diff = Date.now() - ms;
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (diff < min) return "たった今";
  if (diff < hour) return `${Math.floor(diff / min)}分前`;
  if (diff < day) return `${Math.floor(diff / hour)}時間前`;
  if (diff < day * 30) return `${Math.floor(diff / day)}日前`;
  return formatDate(ms).slice(0, 10);
}

export function formatDuration(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (v: number) => String(v).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

export function formatTimecode(seconds: number, fps = 30): string {
  if (!Number.isFinite(seconds)) return "00:00:00.00";
  const p = (v: number, n = 2) => String(v).padStart(n, "0");
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const frame = Math.floor((s % 1) * fps);
  return `${p(h)}:${p(m)}:${p(sec)}.${p(frame)}`;
}

export function dirname(p: string): string {
  const norm = p.replace(/[\\/]+$/, "");
  const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  if (idx <= 0) return norm;
  return norm.slice(0, idx);
}

export function basename(p: string): string {
  const norm = p.replace(/[\\/]+$/, "");
  const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  return idx < 0 ? norm : norm.slice(idx + 1);
}

export function extname(p: string): string {
  const name = basename(p);
  const i = name.lastIndexOf(".");
  return i <= 0 ? "" : name.slice(i + 1).toLowerCase();
}

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${name}`;
}

export const KIND_LABEL: Record<string, string> = {
  folder: "フォルダ",
  image: "画像",
  video: "動画",
  audio: "音声",
  model3d: "3D",
  document: "ドキュメント",
  code: "コード",
  archive: "アーカイブ",
  other: "その他",
};

export const KIND_COLOR: Record<string, string> = {
  folder: "#e7c46a",
  image: "#5ad1a5",
  video: "#7c9cff",
  audio: "#c98bff",
  model3d: "#ff9f5a",
  document: "#e2e6ee",
  code: "#66c2ff",
  archive: "#a7b0c0",
  other: "#8b95a7",
};

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] || kind;
}

export function pluralKind(kind: string, count: number): string {
  return `${kindLabel(kind)} ${formatNumber(count)}`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function shortPath(p: string, max = 64): string {
  if (!p) return "";
  if (p.length <= max) return p;
  const parts = p.split(/[\\/]/);
  const head = parts.slice(0, 2).join("\\");
  const tail = parts.slice(-2).join("\\");
  return `${head}\\…\\${tail}`;
}

export function parseDetail<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
