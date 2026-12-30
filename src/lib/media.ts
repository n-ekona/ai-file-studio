export interface MediaProbe {
  duration: number;
  width: number;
  height: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  bitrate?: number;
}

/** Read duration/resolution from a <video> element; FPS is measured with rVFC when available. */
export function probeVideo(url: string): Promise<MediaProbe> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.src = url;
    const cleanup = () => {
      video.removeAttribute("src");
      video.load();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("動画の読み込みがタイムアウトしました"));
    }, 12_000);
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      const result: MediaProbe = {
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth,
        height: video.videoHeight,
      };
      const rvfc = (
        video as HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
        }
      ).requestVideoFrameCallback;
      if (!rvfc) {
        cleanup();
        resolve(result);
        return;
      }
      let frames = 0;
      const start = performance.now();
      const tick = () => {
        frames++;
        if (frames < 8) {
          rvfc.call(video, tick);
          return;
        }
        const elapsed = (performance.now() - start) / 1000;
        result.fps = elapsed > 0 ? Math.round((frames / elapsed) * 10) / 10 : undefined;
        cleanup();
        resolve(result);
      };
      video.play().then(() => rvfc.call(video, tick)).catch(() => {
        cleanup();
        resolve(result);
      });
    };
    video.onerror = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error("この動画形式はプレビューで再生できません（コーデック非対応）"));
    };
  });
}

/** Capture representative frames as JPEG data URLs (used for multimodal video analysis). */
export async function captureFrames(url: string, count = 2): Promise<string[]> {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.src = url;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("フレーム取得がタイムアウトしました")), 15_000);
    video.onloadeddata = () => {
      clearTimeout(timer);
      resolve();
    };
    video.onerror = () => {
      clearTimeout(timer);
      reject(new Error("動画フレームを取得できません"));
    };
  });
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const canvas = document.createElement("canvas");
  const longest = 960;
  const scale = Math.min(1, longest / Math.max(video.videoWidth, 1));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  const frames: string[] = [];
  if (!ctx) return frames;
  const stops = count === 1 ? [0.25] : Array.from({ length: count }, (_, i) => 0.15 + (i * 0.6) / Math.max(1, count - 1));
  for (const stop of stops) {
    await new Promise<void>((resolve) => {
      const onSeek = () => {
        video.removeEventListener("seeked", onSeek);
        resolve();
      };
      video.addEventListener("seeked", onSeek);
      video.currentTime = Math.min(duration * stop, Math.max(0, duration - 0.05));
    });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    frames.push(canvas.toDataURL("image/jpeg", 0.72));
  }
  video.removeAttribute("src");
  video.load();
  return frames;
}

/**
 * Decode audio into normalized peaks for the waveform view.
 * The PCM AudioBuffer is not returned: keeping it in React state used a lot of RAM for
 * long files. Pass `spectrogramSeconds` to keep only the small text columns, and
 * `sampleRate` to decode at a lower rate (waveform cards only need the shape).
 */
export async function decodePeaks(
  url: string,
  buckets = 900,
  opts: { sampleRate?: number; spectrogramSeconds?: number } = {},
): Promise<{
  peaks: Float32Array;
  duration: number;
  sampleRate: number;
  channels: number;
  spectrogram: { columns: Float32Array[]; fftSize: number } | null;
}> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("音声ファイルを読み込めませんでした");
  const buf = await res.arrayBuffer();
  const Ctx =
    (window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext) as
      | typeof AudioContext
      | undefined;
  const lowRate = opts.sampleRate && typeof OfflineAudioContext !== "undefined" ? opts.sampleRate : 0;
  const ctx = lowRate
    ? (new OfflineAudioContext(1, 1, lowRate) as unknown as BaseAudioContext)
    : Ctx
      ? new Ctx()
      : null;
  if (!ctx) throw new Error("この環境では音声をデコードできません");
  if ("resume" in ctx && typeof (ctx as AudioContext).resume === "function") {
    // A freshly created AudioContext starts suspended until a user gesture in some
    // Chromium builds; resume it so decodeAudioData can actually run.
    try {
      await (ctx as AudioContext).resume();
    } catch {
      /* resume is best-effort */
    }
  }
  let audioBuffer: AudioBuffer;
  try {
    audioBuffer = await ctx.decodeAudioData(buf.slice(0));
  } catch {
    if ("close" in ctx && typeof (ctx as AudioContext).close === "function") await (ctx as AudioContext).close();
    throw new Error("この音声形式はデコードできません（コーデック非対応）");
  }
  if ("close" in ctx && typeof (ctx as AudioContext).close === "function") await (ctx as AudioContext).close();
  const channel = audioBuffer.getChannelData(0);
  const block = Math.max(1, Math.floor(channel.length / buckets));
  const peaks = new Float32Array(buckets);
  for (let i = 0; i < buckets; i++) {
    let max = 0;
    const start = i * block;
    for (let j = 0; j < block; j += 4) {
      const v = Math.abs(channel[start + j] || 0);
      if (v > max) max = v;
    }
    peaks[i] = max;
  }
  const spectrogram = opts.spectrogramSeconds
    ? computeSpectrogram(audioBuffer, opts.spectrogramSeconds)
    : null;
  return {
    peaks,
    duration: audioBuffer.duration,
    sampleRate: audioBuffer.sampleRate,
    channels: audioBuffer.numberOfChannels,
    spectrogram,
  };
}

/** Minimal radix-2 FFT for the spectrogram (no dependency). */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < len / 2; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + len / 2] * curRe - im[i + j + len / 2] * curIm;
        const vIm = re[i + j + len / 2] * curIm + im[i + j + len / 2] * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe;
        im[i + j + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

/** Coarse spectrogram of the first `seconds` of an AudioBuffer → canvas-ready columns. */
export function computeSpectrogram(audioBuffer: AudioBuffer, seconds = 20): { columns: Float32Array[]; fftSize: number } {
  const data = audioBuffer.getChannelData(0);
  const rate = audioBuffer.sampleRate;
  const fftSize = 512;
  const hop = 1024;
  const maxSamples = Math.min(data.length, Math.floor(rate * seconds));
  const columns: Float32Array[] = [];
  const window = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1));
  for (let pos = 0; pos + fftSize < maxSamples; pos += hop) {
    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) re[i] = (data[pos + i] || 0) * window[i];
    fft(re, im);
    const half = fftSize / 2;
    const mags = new Float32Array(half);
    for (let i = 0; i < half; i++) {
      mags[i] = Math.min(1, Math.sqrt(re[i] * re[i] + im[i] * im[i]) * 3);
    }
    columns.push(mags);
  }
  return { columns, fftSize };
}
