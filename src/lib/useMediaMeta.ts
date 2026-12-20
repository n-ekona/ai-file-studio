import { useEffect, useState } from "react";

interface Cached {
  duration?: number;
  width?: number;
  height?: number;
}

const cache = new Map<string, Cached>();
const CACHE_MAX = 300;
function cacheSet(key: string, value: Cached) {
  cache.set(key, value);
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}
const inflight = new Map<string, Promise<Cached>>();
const queue: { url: string; kind: "video" | "audio"; resolve: (v: Cached) => void; reject: (e: unknown) => void }[] = [];
let active = 0;
const MAX_ACTIVE = 3;

function pump() {
  while (active < MAX_ACTIVE && queue.length) {
    const job = queue.shift()!;
    active++;
    const el = document.createElement(job.kind === "video" ? "video" : "audio") as HTMLMediaElement;
    el.preload = "metadata";
    el.muted = true;
    const done = (value?: Cached) => {
      el.removeAttribute("src");
      el.load();
      active--;
      pump();
      if (value) job.resolve(value);
      else job.reject(new Error("metadata failed"));
    };
    const timer = setTimeout(() => done(), 8000);
    el.onloadedmetadata = () => {
      clearTimeout(timer);
      const media = el as HTMLVideoElement;
      done({
        duration: Number.isFinite(el.duration) ? el.duration : undefined,
        width: media.videoWidth || undefined,
        height: media.videoHeight || undefined,
      });
    };
    el.onerror = () => {
      clearTimeout(timer);
      done();
    };
    el.src = job.url;
  }
}

/** Duration/resolution for a media file, throttled so a hundred visible cards stay cheap. */
export function useMediaMeta(url: string | null, kind: "video" | "audio") {
  const [meta, setMeta] = useState<Cached | null>(url ? cache.get(url) || null : null);

  useEffect(() => {
    if (!url) return;
    const hit = cache.get(url);
    if (hit) {
      setMeta(hit);
      return;
    }
    let cancelled = false;
    let promise = inflight.get(url);
    if (!promise) {
      promise = new Promise<Cached>((resolve, reject) => {
        queue.push({ url, kind, resolve, reject });
        pump();
      });
      inflight.set(url, promise);
    }
    promise
      .then((value) => {
        cacheSet(url, value);
        if (!cancelled) setMeta(value);
      })
      .catch(() => {
        if (!cancelled) setMeta({});
      })
      .finally(() => inflight.delete(url));
    return () => {
      cancelled = true;
    };
  }, [url, kind]);

  return meta;
}
