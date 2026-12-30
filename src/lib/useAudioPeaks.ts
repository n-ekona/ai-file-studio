import { useEffect, useState } from "react";
import { decodePeaks } from "./media";

const cache = new Map<string, Float32Array | null>();
const CACHE_MAX = 120;
function cacheSet(key: string, value: Float32Array | null) {
  cache.set(key, value);
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}
const inflight = new Map<string, Promise<Float32Array | null>>();
const queue: (() => void)[] = [];
let active = 0;
const MAX = 2;

function pump() {
  while (active < MAX && queue.length) {
    const run = queue.shift()!;
    active++;
    run();
  }
}

/** Tiny waveform snapshot for audio grid cards. Capped in size + concurrency. */
export function useAudioPeaks(url: string | null, size: number, fallbackSeed: string) {
  const [peaks, setPeaks] = useState<Float32Array | null>(() => (url ? cache.get(url) ?? null : null));

  useEffect(() => {
    if (!url) return;
    const hit = cache.get(url);
    if (hit !== undefined) {
      setPeaks(hit);
      return;
    }
    let cancelled = false;
    let promise = inflight.get(url);
    if (!promise) {
      promise = new Promise<Float32Array | null>((resolve) => {
        queue.push(async () => {
          try {
            // Waveform cards only need the shape: decode at a low sample rate to
            // keep the temporary AudioBuffer small.
            const decoded = await decodePeaks(url, 96, { sampleRate: 11025 });
            resolve(decoded.peaks);
          } catch {
            resolve(null);
          } finally {
            active--;
            pump();
          }
        });
        pump();
      });
      inflight.set(url, promise);
    }
    promise
      .then((value) => {
        cacheSet(url, value);
        if (!cancelled) setPeaks(value);
      })
      .finally(() => inflight.delete(url));
    return () => {
      cancelled = true;
    };
  }, [url, size]);

  if (peaks) return peaks;
  // Deterministic fallback silhouette so the card still communicates "audio".
  const fallback = new Float32Array(48);
  let h = 0;
  for (let i = 0; i < fallbackSeed.length; i++) h = (h * 33 + fallbackSeed.charCodeAt(i)) % 9973;
  for (let i = 0; i < fallback.length; i++) {
    h = (h * 9301 + 49297) % 233280;
    fallback[i] = 0.15 + (h / 233280) * 0.6 * Math.abs(Math.sin(i / 5));
  }
  return fallback;
}
