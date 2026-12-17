export type ClipProgress = (msg: string) => void;

function pickMime(candidates: string[]): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return "";
}

export function suggestedExt(mime: string): string {
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("ogg")) return "ogg";
  return "webm";
}

function loadMedia(el: HTMLMediaElement, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("読み込みがタイムアウトしました")), 20_000);
    const onLoaded = () => {
      clearTimeout(timer);
      resolve();
    };
    const onError = () => {
      clearTimeout(timer);
      reject(new Error("このメディアを読み込めません"));
    };
    el.addEventListener("loadeddata", onLoaded, { once: true });
    el.addEventListener("error", onError, { once: true });
    el.src = url;
    el.load();
  });
}

function waitForSeek(el: HTMLMediaElement): Promise<void> {
  return new Promise((resolve) => {
    const onSeeked = () => {
      el.removeEventListener("seeked", onSeeked);
      resolve();
    };
    el.addEventListener("seeked", onSeeked, { once: true });
  });
}

// Capture the element's video and audio without playing sound from the speakers:
// the audio is routed into Web Audio and only sent to the recorder. If Web Audio
// is unavailable, the element is muted so nothing is audible.
function silentCapture(el: HTMLMediaElement): MediaStream {
  const cap = (el as any).captureStream() as MediaStream;
  const tracks: MediaStreamTrack[] = [...cap.getVideoTracks()];
  let routed = false;
  try {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (AC) {
      const ac = new AC();
      const src = ac.createMediaElementSource(el);
      const dst = ac.createMediaStreamDestination();
      src.connect(dst);
      const at = dst.stream.getAudioTracks()[0];
      if (at) {
        tracks.push(at);
        routed = true;
      }
      void ac.resume?.();
    }
  } catch {
    /* fall back to muting below */
  }
  if (!routed) {
    el.muted = true;
    tracks.push(...cap.getAudioTracks());
  }
  return new MediaStream(tracks);
}

function cleanup(el: HTMLMediaElement) {
  try {
    el.pause();
    el.removeAttribute("src");
    el.load();
  } catch {
    /* ignore */
  }
}

export async function getMediaDuration(url: string, kind: "video" | "audio"): Promise<number> {
  const el = kind === "video" ? document.createElement("video") : document.createElement("audio");
  await loadMedia(el, url);
  const d = Number.isFinite(el.duration) ? el.duration : 0;
  cleanup(el);
  return d;
}

export async function clipVideo(url: string, start: number, end: number, onProgress?: ClipProgress): Promise<Blob> {
  const mime = pickMime(["video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]);
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.playsInline = true;
  video.volume = 1;
  onProgress?.("動画を読み込み中…");
  await loadMedia(video, url);
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const s = Math.max(0, Math.min(start, duration));
  const e = Math.max(s + 0.1, Math.min(end, duration || end));
  const stream = silentCapture(video);
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size) chunks.push(ev.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  onProgress?.("クリップを記録中…");
  recorder.start(200);
  video.currentTime = s;
  await waitForSeek(video);
  await video.play().catch(() => {});
  const tick = () => {
    if (video.currentTime >= e - 0.05) {
      video.pause();
      if (recorder.state !== "inactive") recorder.stop();
    } else {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
  await stopped;
  cleanup(video);
  const type = mime || "video/webm";
  return new Blob(chunks, { type });
}

export async function clipAudio(url: string, start: number, end: number, onProgress?: ClipProgress): Promise<Blob> {
  const mime = pickMime(["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]);
  const audio = document.createElement("audio");
  audio.crossOrigin = "anonymous";
  onProgress?.("音声を読み込み中…");
  await loadMedia(audio, url);
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const s = Math.max(0, Math.min(start, duration));
  const e = Math.max(s + 0.1, Math.min(end, duration || end));
  const stream = silentCapture(audio);
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size) chunks.push(ev.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  onProgress?.("クリップを記録中…");
  recorder.start(200);
  audio.currentTime = s;
  await waitForSeek(audio);
  await audio.play().catch(() => {});
  const tick = () => {
    if (audio.currentTime >= e - 0.05) {
      audio.pause();
      if (recorder.state !== "inactive") recorder.stop();
    } else {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
  await stopped;
  cleanup(audio);
  const type = mime || "audio/webm";
  return new Blob(chunks, { type });
}

export async function compressVideo(url: string, targetMB: number, onProgress?: ClipProgress): Promise<Blob> {
  const mime = pickMime(["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]);
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.playsInline = true;
  video.muted = true;
  onProgress?.("動画を読み込み中…");
  await loadMedia(video, url);
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  if (!duration) {
    cleanup(video);
    throw new Error("動画の長さを取得できませんでした");
  }
  const targetBytes = Math.max(1, targetMB) * 1024 * 1024;
  const bitsPerSec = Math.max(120_000, Math.floor((targetBytes * 8) / duration));
  const stream = (video as any).captureStream();
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bitsPerSec } : { videoBitsPerSecond: bitsPerSec });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size) chunks.push(ev.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  onProgress?.("圧縮中…");
  recorder.start(500);
  video.currentTime = 0;
  await waitForSeek(video);
  await video.play().catch(() => {});
  const tick = () => {
    if (video.ended || video.currentTime >= duration - 0.05) {
      video.pause();
      if (recorder.state !== "inactive") recorder.stop();
    } else {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
  await stopped;
  cleanup(video);
  const type = mime || "video/webm";
  return new Blob(chunks, { type });
}
