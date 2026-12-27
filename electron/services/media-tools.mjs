// FFmpeg helpers for video/audio clipping and compression.
// FFmpeg encodes much faster than real time and writes proper MP4 (H.264/AAC),
// unlike the browser MediaRecorder fallback in the renderer.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let cached;

function exeName(base) {
  return process.platform === "win32" ? `${base}.exe` : base;
}

function works(bin) {
  try {
    const r = spawnSync(bin, ["-hide_banner", "-version"], { windowsHide: true, timeout: 5000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

function wingetCandidates() {
  const out = [];
  try {
    const base = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Packages");
    for (const dir of fs.readdirSync(base)) {
      if (!/ffmpeg/i.test(dir)) continue;
      const full = path.join(base, dir);
      const stack = [full];
      let depth = 0;
      while (stack.length && depth < 400) {
        const cur = stack.shift();
        depth++;
        let st;
        try {
          st = fs.statSync(cur);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          try {
            for (const name of fs.readdirSync(cur)) stack.push(path.join(cur, name));
          } catch {
            /* ignore */
          }
        } else if (path.basename(cur).toLowerCase() === exeName("ffmpeg").toLowerCase()) {
          out.push(cur);
          break;
        }
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function findFfmpeg() {
  if (cached !== undefined) return cached;
  const candidates = [];
  if (process.env.AIFS_FFMPEG) candidates.push(process.env.AIFS_FFMPEG);
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, "ffmpeg", exeName("ffmpeg")));
  candidates.push("ffmpeg");
  candidates.push(path.join("C:", "ffmpeg", "bin", exeName("ffmpeg")), path.join("C:", "ProgramData", "chocolatey", "bin", exeName("ffmpeg")));
  candidates.push(...wingetCandidates());
  for (const c of candidates) {
    if (works(c)) {
      cached = c;
      return c;
    }
  }
  cached = null;
  return cached;
}

/** Duration in seconds, plus whether the file has video/audio streams. */
export function probeMedia(ffmpeg, file) {
  return new Promise((resolve) => {
    let err = "";
    let child;
    try {
      child = spawn(ffmpeg, ["-hide_banner", "-i", file], { windowsHide: true });
    } catch {
      resolve({ duration: 0, hasVideo: false, hasAudio: false });
      return;
    }
    child.stderr.on("data", (buf) => {
      err += buf.toString();
      if (err.length > 40000) err = err.slice(-20000);
    });
    child.on("error", () => resolve({ duration: 0, hasVideo: false, hasAudio: false }));
    child.on("close", () => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
      const duration = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
      resolve({
        duration: Number.isFinite(duration) ? duration : 0,
        hasVideo: /Stream #\d+:\d+.*Video:/.test(err),
        hasAudio: /Stream #\d+:\d+.*Audio:/.test(err),
      });
    });
  });
}

function lastError(stderr) {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/error|invalid|no such|not found|failed/i.test(lines[i])) return lines[i].slice(0, 300);
  }
  return lines[lines.length - 1]?.slice(0, 300) || "";
}

function runFfmpeg(ffmpeg, args, { duration = 0, base = 0, span = 100, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(ffmpeg, args, { windowsHide: true });
    } catch (e) {
      reject(new Error(`FFmpeg を起動できません: ${e.message}`));
      return;
    }
    let stderr = "";
    child.stderr.on("data", (buf) => {
      stderr += buf.toString();
      if (stderr.length > 30000) stderr = stderr.slice(-12000);
    });
    let partial = "";
    child.stdout.on("data", (buf) => {
      partial += buf.toString();
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() || "";
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
        if (m && duration > 0 && onProgress) {
          const sec = Number(m[1]) / 1e6;
          const ratio = Math.max(0, Math.min(1, sec / duration));
          onProgress(Math.max(0, Math.min(100, base + ratio * span)));
        }
      }
    });
    child.on("error", (e) => reject(new Error(`FFmpeg を起動できません: ${e.message}`)));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(lastError(stderr) || `FFmpeg が失敗しました (code ${code})`));
    });
  });
}

function progressOpts() {
  return ["-hide_banner", "-y", "-nostats", "-progress", "pipe:1"];
}

export async function clipVideoToFile({ ffmpeg, input, dest, start, end, onProgress }) {
  const info = await probeMedia(ffmpeg, input);
  const dur = info.duration || 0;
  const s = Math.max(0, Math.min(Number(start) || 0, dur || Number(start) || 0));
  const e = Math.max(s + 0.05, Math.min(Number(end) || dur || s + 0.05, dur || Number(end) || s + 0.05));
  const length = Math.max(0.05, e - s);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const args = [
    ...progressOpts(),
    ...(s > 0 ? ["-ss", String(s)] : []),
    "-i",
    input,
    "-t",
    String(length),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"]),
    "-movflags",
    "+faststart",
    dest,
  ];
  await runFfmpeg(ffmpeg, args, { duration: length, onProgress });
  return dest;
}

export async function clipAudioToFile({ ffmpeg, input, dest, start, end, onProgress }) {
  const info = await probeMedia(ffmpeg, input);
  const dur = info.duration || 0;
  const s = Math.max(0, Math.min(Number(start) || 0, dur || Number(start) || 0));
  const e = Math.max(s + 0.05, Math.min(Number(end) || dur || s + 0.05, dur || Number(end) || s + 0.05));
  const length = Math.max(0.05, e - s);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const ext = path.extname(dest).toLowerCase();
  const codecArgs =
    ext === ".wav"
      ? ["-c:a", "pcm_s16le"]
      : ext === ".m4a" || ext === ".aac"
        ? ["-c:a", "aac", "-b:a", "192k"]
        : ["-c:a", "libmp3lame", "-q:a", "2"];
  const args = [
    ...progressOpts(),
    ...(s > 0 ? ["-ss", String(s)] : []),
    "-i",
    input,
    "-t",
    String(length),
    "-vn",
    ...codecArgs,
    dest,
  ];
  await runFfmpeg(ffmpeg, args, { duration: length, onProgress });
  return dest;
}

/**
 * Rust helper (aifs-core compress-video): single-pass libx264 encode with progress
 * reporting. Resolves null when the helper is unavailable or fails, so the caller
 * can fall back to the JavaScript FFmpeg path.
 */
export function compressVideoNative({ nativeExe, ffmpeg, input, dest, targetMB, onProgress }) {
  return new Promise((resolve) => {
    if (!nativeExe) {
      resolve(null);
      return;
    }
    let child;
    try {
      child = spawn(nativeExe, ["compress-video", input, dest, String(targetMB), ffmpeg], {
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    let partial = "";
    child.stdout.on("data", (buf) => {
      partial += buf.toString();
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() || "";
      for (const line of lines) {
        const m = /^PROGRESS (\d+)/.exec(line.trim());
        if (m && onProgress) onProgress(Number(m[1]));
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? { dest, native: true } : null));
  });
}

export async function compressVideoToFile({ ffmpeg, input, dest, targetMB, onProgress }) {
  const info = await probeMedia(ffmpeg, input);
  if (!info.duration || !info.hasVideo) throw new Error("動画の長さを取得できませんでした");
  const targetBytes = Math.max(1, Number(targetMB) || 10) * 1024 * 1024;
  const audioKbps = info.hasAudio ? 128 : 0;
  const totalKbps = (targetBytes * 8) / 1000 / info.duration;
  const videoKbps = Math.max(120, Math.floor(totalKbps - audioKbps));
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  // One pass with a bitrate cap: about half the time of a two-pass encode and
  // still lands near the target size.
  await runFfmpeg(
    ffmpeg,
    [
      ...progressOpts(),
      "-i",
      input,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-b:v",
      `${videoKbps}k`,
      "-maxrate",
      `${Math.round(videoKbps * 1.5)}k`,
      "-bufsize",
      `${videoKbps * 2}k`,
      "-pix_fmt",
      "yuv420p",
      ...(info.hasAudio ? ["-c:a", "aac", "-b:a", `${audioKbps}k`] : ["-an"]),
      "-movflags",
      "+faststart",
      dest,
    ],
    { duration: info.duration, base: 0, span: 100, onProgress },
  );
  return dest;
}
