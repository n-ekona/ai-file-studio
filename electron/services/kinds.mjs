// File kind + MIME detection. Single source of truth shared by the main process.
export const IMAGE_EXT = [
  "jpg", "jpeg", "png", "webp", "gif", "svg", "bmp", "tif", "tiff", "avif", "heic", "ico",
  "psd", "ai", "exr", "hdr", "dng", "cr2", "nef", "arw", "raf", "kra", "clip",
];
export const VIDEO_EXT = [
  "mp4", "mov", "avi", "mkv", "webm", "m4v", "wmv", "flv", "mpg", "mpeg", "mts", "m2ts",
  "ogv", "3gp", "braw", "r3d",
];
export const AUDIO_EXT = [
  "mp3", "wav", "flac", "aac", "m4a", "ogg", "oga", "opus", "aiff", "aif", "wma", "caf", "mid", "midi",
];
export const MODEL3D_EXT = [
  "obj", "fbx", "glb", "gltf", "stl", "blend", "usd", "usdz", "abc", "ply", "dae", "3ds", "max", "ma", "mb",
];
export const DOCUMENT_EXT = [
  "pdf", "txt", "md", "markdown", "rtf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv",
  "epub", "srt", "vtt", "log", "nfo",
];
export const CODE_EXT = [
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "json", "jsonc", "html", "htm", "css", "scss", "sass",
  "less", "py", "pyw", "c", "cc", "cpp", "cxx", "h", "hpp", "cs", "rs", "go", "java", "kt", "swift",
  "php", "rb", "lua", "sh", "bash", "ps1", "bat", "cmd", "sql", "yml", "yaml", "toml", "ini",
  "xml", "glsl", "hlsl", "wgsl", "vue", "svelte", "dart", "ipynb",
];
export const ARCHIVE_EXT = ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "zst", "iso"];

const toSet = (list) => new Set(list);
const KIND_SETS = {
  image: toSet(IMAGE_EXT),
  video: toSet(VIDEO_EXT),
  audio: toSet(AUDIO_EXT),
  model3d: toSet(MODEL3D_EXT),
  document: toSet(DOCUMENT_EXT),
  code: toSet(CODE_EXT),
  archive: toSet(ARCHIVE_EXT),
};

export const extOf = (name) => {
  const i = name.lastIndexOf(".");
  return i <= 0 ? "" : name.slice(i + 1).toLowerCase();
};

export function kindOf(name, isDir = false) {
  if (isDir) return "folder";
  const ext = extOf(name);
  for (const [kind, set] of Object.entries(KIND_SETS)) {
    if (set.has(ext)) return kind;
  }
  return "other";
}

const MIME = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  svg: "image/svg+xml", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", avif: "image/avif",
  ico: "image/x-icon", heic: "image/heic",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
  avi: "video/x-msvideo", wmv: "video/x-ms-wmv", flv: "video/x-flv", mpg: "video/mpeg", mpeg: "video/mpeg",
  ogv: "video/ogg", "3gp": "video/3gpp", mts: "video/mp2t", m2ts: "video/mp2t",
  mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", aac: "audio/aac", m4a: "audio/mp4",
  ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", aiff: "audio/aiff", aif: "audio/aiff",
  wma: "audio/x-ms-wma", caf: "audio/x-caf", mid: "audio/midi", midi: "audio/midi",
  pdf: "application/pdf", json: "application/json", ipynb: "application/x-ipynb+json", txt: "text/plain", md: "text/markdown",
  markdown: "text/markdown", csv: "text/csv", html: "text/html", htm: "text/html", css: "text/css",
  js: "text/javascript", mjs: "text/javascript", ts: "text/plain", tsx: "text/plain", jsx: "text/plain",
  xml: "application/xml", yml: "text/plain", yaml: "text/plain", toml: "text/plain",
  glb: "model/gltf-binary", gltf: "model/gltf+json", obj: "text/plain", stl: "model/stl", fbx: "application/octet-stream",
  zip: "application/zip", rar: "application/vnd.rar", "7z": "application/x-7z-compressed",
};

export const mimeOf = (name) => MIME[extOf(name)] || "application/octet-stream";

export const isTextPreviewable = (kind, ext) =>
  kind === "code" || kind === "document" || ["txt", "md", "markdown", "json", "csv", "log", "srt", "vtt", "html", "css", "ipynb"].includes(ext);
