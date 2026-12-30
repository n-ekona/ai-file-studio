import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { FileEntry } from "../lib/types";
import {
  formatBytes, formatDate, formatDuration, formatNumber, formatTimecode, kindLabel, KIND_COLOR,
} from "../lib/format";
import { Icon, KIND_GLYPH } from "./icons";
import { isDesktop } from "../lib/bridge";
import { decodePeaks, probeVideo } from "../lib/media";
import { clipAudio, clipVideo, compressVideo, suggestedExt } from "../lib/mediaClip";
import { NotebookPreview } from "./NotebookPreview";
import { MidiPreview } from "./MidiPreview";

function InfoRow({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="info-row">
      <span className="info-label">{label}</span>
      <span className={`info-value ${mono ? "mono" : ""}`}>{value}</span>
    </div>
  );
}

// ------------------------------------------------------------------ image
function ImagePreview({ entry }: { entry: FileEntry }) {
  const api = useStudio((s) => s.api)!;
  const next = useStudio((s) => s.listing.entries.filter((e) => e.kind === "image"));
  const index = next.findIndex((e) => e.path === entry.path);
  const go = (delta: number) => {
    const target = next[(index + delta + next.length) % next.length];
    if (target) {
      useStudio.getState().select(target.path);
      useStudio.getState().setLightbox(target.path);
    }
  };
  // Preview the image with a thumbnail sized to the panel width, so large photos are
  // not decoded at full resolution (the lightbox still uses the original file).
  const boxRef = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [boxW, setBoxW] = useState(0);
  const animated = entry.ext === "gif" || entry.ext === "svg";

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    const full = api.fileUrl(entry.path);
    if (animated) {
      setSrc(full);
      return;
    }
    if (!boxW) return;
    const dpr = window.devicePixelRatio || 1;
    const px = Math.min(2048, Math.max(256, Math.round(boxW * dpr)));
    setSrc(null);
    api
      .thumb(entry.path, { mtime: entry.mtime, size: entry.size, px })
      .then((r) => {
        if (alive) setSrc(api.fileUrl(r.path));
      })
      .catch(() => {
        if (alive) setSrc(full);
      });
    return () => {
      alive = false;
    };
  }, [api, entry.path, entry.ext, entry.mtime, entry.size, boxW, animated]);

  return (
    <div className="media-box image" ref={boxRef}>
      {src ? (
        <img src={src} alt={entry.name} onClick={() => useStudio.getState().setLightbox(entry.path)} />
      ) : (
        <div className="media-loading"><span className="spinner" /> 画像を読み込み中…</div>
      )}
      <div className="media-hint">クリックで拡大 · ←→ で前後</div>
      {next.length > 1 ? (
        <div className="media-nav">
          <button className="icon-btn" onClick={() => go(-1)} title="前の画像">
            <Icon name="back" size={14} />
          </button>
          <span>
            {index + 1} / {next.length}
          </span>
          <button className="icon-btn" onClick={() => go(1)} title="次の画像">
            <Icon name="forward" size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

// Windows Shell thumbnails cover the layered design formats Chromium cannot
// decode (.ai, .psd, .clip, ...): Illustrator and Clip Studio register a
// thumbnail provider, so the preview comes from the same source as Explorer.
const SHELL_IMAGE_EXT = new Set(["ai", "psd", "psb", "clip", "kra", "xcf", "exr", "hdr"]);

function ShellImagePreview({ entry }: { entry: FileEntry }) {
  const api = useStudio((s) => s.api)!;
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setUrl(null);
    setError(null);
    api
      .thumb(entry.path, { mtime: entry.mtime, size: entry.size, px: 1400 })
      .then((res) => {
        if (alive) setUrl(api.fileUrl(res.path));
      })
      .catch(() => {
        if (alive) {
          setError("プレビューを取得できませんでした。該当アプリのWindowsサムネイルが必要です。");
        }
      });
    return () => {
      alive = false;
    };
  }, [api, entry.path, entry.mtime, entry.size]);

  return (
    <div className="media-box image">
      {url ? <img src={url} alt={entry.name} /> : <div className="media-error">{error ?? "プレビューを準備中…"}</div>}
      {url ? <div className="media-hint">.{entry.ext.toUpperCase()} · Windowsのサムネイルから生成</div> : null}
    </div>
  );
}

// ------------------------------------------------------------------ playlist
function MediaPlaylist({
  playlist,
  currentPath,
  onPick,
}: {
  playlist: FileEntry[];
  currentPath: string;
  onPick: (path: string) => void;
}) {
  const index = playlist.findIndex((e) => e.path === currentPath);
  const prev = playlist[(index - 1 + playlist.length) % playlist.length];
  const next = playlist[(index + 1) % playlist.length];
  return (
    <div className="media-playlist">
      <div className="media-playlist-head">
        <strong>プレイリスト</strong>
        <span className="muted small">
          {playlist.length ? `${index + 1} / ${playlist.length}` : "0 / 0"}
        </span>
        <span className="spacer" />
        <button
          className="icon-btn"
          title="前へ"
          disabled={playlist.length < 2}
          onClick={() => prev && onPick(prev.path)}
        >
          <Icon name="back" size={13} />
        </button>
        <button
          className="icon-btn"
          title="次へ"
          disabled={playlist.length < 2}
          onClick={() => next && onPick(next.path)}
        >
          <Icon name="forward" size={13} />
        </button>
      </div>
      <div className="media-playlist-list">
        {playlist.map((e) => (
          <button
            key={e.path}
            className={`media-playlist-item ${e.path === currentPath ? "active" : ""}`}
            title={e.path}
            onClick={() => onPick(e.path)}
          >
            <span className="media-playlist-kind">{e.kind === "video" ? "🎬" : "🎵"}</span>
            <span className="media-playlist-name">{e.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ video
function VideoPreview({
  entry,
  playlist,
  onPlayEntry,
  autoPlay,
}: {
  entry: FileEntry;
  playlist: FileEntry[];
  onPlayEntry: (path: string) => void;
  autoPlay: boolean;
}) {
  const api = useStudio((s) => s.api)!;
  const ref = useRef<HTMLVideoElement>(null);
  const [showPlaylist, setShowPlaylist] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [clipStart, setClipStart] = useState(0);
  const [clipEnd, setClipEnd] = useState(0);
  const [compressMB, setCompressMB] = useState(10);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = api.fileUrl(entry.path);

  useEffect(() => {
    setError(null);
    setFps(null);
    setSize(null);
    setTime(0);
    setPlaying(false);
    probeVideo(url)
      .then((info) => {
        setSize({ w: info.width, h: info.height });
        if (info.fps) setFps(info.fps);
      })
      .catch(() => {
        /* metadata probe is best-effort */
      });
  }, [url]);

  const toggle = () => {
    const el = ref.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => setError("この動画を再生できません（コーデック非対応の可能性）"));
    } else {
      el.pause();
    }
  };

  const step = (frames: number) => {
    const el = ref.current;
    if (!el) return;
    el.pause();
    el.currentTime = Math.max(0, Math.min(el.duration || 0, el.currentTime + frames / (fps || 30)));
  };

  useEffect(() => {
    const onToggle = () => toggle();
    window.addEventListener("studio:preview-play-pause", onToggle);
    return () => window.removeEventListener("studio:preview-play-pause", onToggle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="video-wrap">
      <video
        ref={ref}
        src={url}
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration || 0);
          setClipEnd(e.currentTarget.duration || 0);
          setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight });
          if (autoPlay) void e.currentTarget.play().catch(() => {});
        }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          const i = playlist.findIndex((p) => p.path === entry.path);
          const next = playlist[(i + 1) % playlist.length];
          if (i >= 0 && playlist.length > 1 && next && next.path !== entry.path) onPlayEntry(next.path);
        }}
        onError={() => setError("この動画を読み込めません（コーデック非対応の可能性）")}
        onClick={toggle}
        playsInline
      />
      {error ? <div className="media-error">{error}</div> : null}
      <div className="video-controls">
        <button className="icon-btn" onClick={toggle} title={playing ? "一時停止" : "再生"}>
          <Icon name={playing ? "pause" : "play"} size={15} />
        </button>
        <span className="time mono">{formatTimecode(time, fps || 30)}</span>
        <input
          className="seek"
          type="range"
          min={0}
          max={duration || 0}
          step={0.01}
          value={Math.min(time, duration || 0)}
          onChange={(e) => {
            const el = ref.current;
            if (el) el.currentTime = Number(e.target.value);
          }}
        />
        <span className="time mono">{formatDuration(duration)}</span>
        <button className="icon-btn" onClick={() => step(-1)} title="1フレーム戻る">
          ‹|
        </button>
        <button className="icon-btn" onClick={() => step(1)} title="1フレーム進む">
          |›
        </button>
        <div className="vol">
          <Icon name="wifi" size={13} />
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolume(v);
              if (ref.current) ref.current.volume = v;
            }}
          />
        </div>
        <select
          value={speed}
          onChange={(e) => {
            const v = Number(e.target.value);
            setSpeed(v);
            if (ref.current) ref.current.playbackRate = v;
          }}
          title="再生速度"
        >
          {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <button
          className="icon-btn"
          title="ピクチャインピクチャ（小窓で再生）"
          disabled={!isDesktop}
          onClick={() =>
            void api.openMiniPlayer(entry.path, "video").catch((e) => setError((e as Error).message))
          }
        >
          <Icon name="pip" size={14} />
        </button>
        <button
          className="icon-btn"
          title="フルスクリーン"
          onClick={() => void ref.current?.requestFullscreen?.()}
        >
          <Icon name="fullscreen" size={14} />
        </button>
        <button
          className={`icon-btn ${showPlaylist ? "active" : ""}`}
          title="プレイリスト"
          onClick={() => setShowPlaylist((v) => !v)}
        >
          <Icon name="grid" size={14} />
        </button>
      </div>
      {showPlaylist ? <MediaPlaylist playlist={playlist} currentPath={entry.path} onPick={onPlayEntry} /> : null}
      <div className="media-facts">
        <span>{size ? `${size.w}×${size.h}` : "解像度 —"}</span>
        <span>{fps ? `${fps} fps` : "fps 計測中"}</span>
        <span>{formatDuration(duration)}</span>
        <span>{entry.ext.toUpperCase()}</span>
        <span>{duration ? `${Math.round((entry.size * 8) / duration / 1000)} kbps` : "—"}</span>
      </div>
      {isDesktop ? (
        <div className="media-tools">
          <div className="media-tool-row">
            <label>クリップ開始(秒)</label>
            <input type="number" min={0} step={0.1} value={clipStart} onChange={(e) => setClipStart(Number(e.target.value))} />
            <label>終了(秒)</label>
            <input type="number" min={0} step={0.1} value={clipEnd} onChange={(e) => setClipEnd(Number(e.target.value))} />
            <button className="btn small" disabled={busy} onClick={async () => {
              setBusy(true); setMsg("クリップ中…");
              const off = api.onMediaProgress?.((p) => setMsg(p.msg));
              try {
                const base = entry.name.replace(/\.[^.]+$/, "");
                const dest = await api.pickSaveFile("クリップを保存", `${base}_clip.mp4`, [{ name: "MP4 動画", extensions: ["mp4"] }]);
                if (!dest) { setMsg(null); return; }
                const tools = await api.mediaTools();
                if (tools.ffmpeg) {
                  await api.clipVideo({ path: entry.path, start: clipStart, end: clipEnd, dest });
                  setMsg("保存しました");
                } else {
                  const blob = await clipVideo(api.fileUrl(entry.path), clipStart, clipEnd, (m) => setMsg(m));
                  const ext = suggestedExt(blob.type);
                  const b64 = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
                  await api.writeFile(dest.replace(/\.mp4$/i, `.${ext}`), b64);
                  setMsg("保存しました");
                }
              } catch (e) { setMsg((e as Error).message); } finally { off?.(); setBusy(false); }
            }}>クリップを保存</button>
          </div>
          <div className="media-tool-row">
            <label>圧縮目標(MB)</label>
            <input type="number" min={1} step={1} value={compressMB} onChange={(e) => setCompressMB(Number(e.target.value))} />
            <button className="btn small" disabled={busy} onClick={async () => {
              setBusy(true); setMsg("圧縮中…");
              const off = api.onMediaProgress?.((p) => setMsg(p.msg));
              const done = () => {
                setMsg("保存しました");
                const st = useStudio.getState();
                st.toast("動画の圧縮が完了しました", "success");
                st.notifyDesktop("動画の圧縮が完了しました", entry.name);
              };
              try {
                const base = entry.name.replace(/\.[^.]+$/, "");
                if ((await api.mediaTools()).ffmpeg) {
                  const dest = await api.pickSaveFile("圧縮動画を保存", `${base}_compressed.mp4`, [{ name: "MP4 動画", extensions: ["mp4"] }]);
                  if (!dest) { setMsg(null); return; }
                  await api.compressVideo({ path: entry.path, targetMB: compressMB, dest });
                  done();
                } else {
                  const blob = await compressVideo(api.fileUrl(entry.path), compressMB, (m) => setMsg(m));
                  const ext = suggestedExt(blob.type);
                  const dest = await api.pickSaveFile("圧縮動画を保存", `${base}_compressed.${ext}`, [{ name: "Video", extensions: [ext] }]);
                  if (dest) {
                    const b64 = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
                    await api.writeFile(dest, b64);
                    done();
                  } else setMsg(null);
                }
              } catch (e) {
                const message = (e as Error).message;
                setMsg(message);
                const st = useStudio.getState();
                st.toast(`動画の圧縮に失敗しました: ${message}`, "error");
                st.notifyDesktop("動画の圧縮に失敗しました", `${entry.name}: ${message}`);
              } finally { off?.(); setBusy(false); }
            }}>圧縮して保存</button>
          </div>
          {msg ? <div className="media-tool-progress">{msg}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ audio
function AudioPreview({
  entry,
  playlist,
  onPlayEntry,
  autoPlay,
}: {
  entry: FileEntry;
  playlist: FileEntry[];
  onPlayEntry: (path: string) => void;
  autoPlay: boolean;
}) {
  const api = useStudio((s) => s.api)!;
  const url = api.fileUrl(entry.path);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [showPlaylist, setShowPlaylist] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const specRef = useRef<HTMLCanvasElement>(null);
  const [decoded, setDecoded] = useState<{
    peaks: Float32Array;
    duration: number;
    sampleRate: number;
    channels: number;
    spectrogram: { columns: Float32Array[]; fftSize: number } | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [volume, setVolume] = useState(1);
  const [spectrogram, setSpectrogram] = useState(false);
  const [clipStart, setClipStart] = useState(0);
  const [clipEnd, setClipEnd] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setDecoded(null);
    setError(null);
    if (!isDesktop) return;
    decodePeaks(url, 900, { spectrogramSeconds: 20 })
      .then((d) => { if (alive) { setDecoded(d); setClipEnd(d.duration); } })
      .catch((err) => alive && setError((err as Error).message));
    return () => {
      alive = false;
    };
  }, [url]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  // Waveform + playhead
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !decoded) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      const peaks = decoded.peaks;
      const progress = decoded.duration ? time / decoded.duration : 0;
      const mid = h / 2;
      for (let x = 0; x < w; x++) {
        const i = Math.floor((x / w) * peaks.length);
        const amp = Math.max(1, peaks[i] * (h / 2) * 0.92);
        ctx.fillStyle = x / w < progress ? "#7c9cff" : "rgba(124,156,255,0.35)";
        ctx.fillRect(x, mid - amp, 1, amp * 2);
      }
      ctx.fillStyle = "#ffffffcc";
      const px = progress * w;
      ctx.fillRect(px, 0, 1, h);
    };
    draw();
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [decoded, time, playing]);

  // Spectrogram
  useEffect(() => {
    const canvas = specRef.current;
    if (!canvas || !decoded || !spectrogram) return;
    if (!decoded.spectrogram) return;
    const { columns, fftSize } = decoded.spectrogram;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#0b0d12";
    ctx.fillRect(0, 0, w, h);
    const colW = w / Math.max(1, columns.length);
    for (let x = 0; x < columns.length; x++) {
      const col = columns[x];
      for (let y = 0; y < fftSize / 2; y += 2) {
        const mag = col[y];
        if (mag <= 0.02) continue;
        const hue = 240 - mag * 220;
        ctx.fillStyle = `hsla(${hue}, 95%, ${Math.min(65, 12 + mag * 70)}%, ${Math.min(1, mag + 0.15)})`;
        ctx.fillRect(x * colW, h - (y / (fftSize / 2)) * h, Math.max(1, colW), Math.max(1, h / (fftSize / 2)) + 1);
      }
    }
  }, [decoded, spectrogram]);

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = audioRef.current;
    if (!el || !decoded) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    el.currentTime = ratio * decoded.duration;
    setTime(el.currentTime);
  };

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => setError("この音声を再生できません"));
    else el.pause();
  };

  useEffect(() => {
    const onToggle = () => toggle();
    window.addEventListener("studio:preview-play-pause", onToggle);
    return () => window.removeEventListener("studio:preview-play-pause", onToggle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="audio-wrap">
      <audio
        ref={audioRef}
        src={url}
        onLoadedMetadata={(e) => {
          if (autoPlay) void e.currentTarget.play().catch(() => {});
        }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          const i = playlist.findIndex((p) => p.path === entry.path);
          const next = playlist[(i + 1) % playlist.length];
          if (i >= 0 && playlist.length > 1 && next && next.path !== entry.path) onPlayEntry(next.path);
        }}
        onError={() => setError("この音声を再生できません（コーデック非対応の可能性）")}
      />
      <div className="wave-wrap" onClick={seek}>
        {decoded ? <canvas ref={canvasRef} className="waveform" /> : <div className="wave-placeholder">{error ? "波形を生成できません" : "波形を解析中…"}</div>}
      </div>
      <div className="audio-controls">
        <button className="btn primary small" onClick={toggle}>
          <Icon name={playing ? "pause" : "play"} size={14} /> {playing ? "一時停止" : "再生"}
        </button>
        <span className="mono time">
          {formatDuration(time)} / {formatDuration(decoded?.duration)}
        </span>
        <div className="vol">
          <Icon name="wifi" size={13} />
          <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
        </div>
        <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} title="再生速度">
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <button className={`btn ghost small ${spectrogram ? "active" : ""}`} onClick={() => setSpectrogram((v) => !v)}>
          スペクトログラム
        </button>
        <button
          className="btn ghost small"
          title="ピクチャインピクチャ（小窓で再生）"
          disabled={!isDesktop}
          onClick={() =>
            void api.openMiniPlayer(entry.path, "audio").catch((e) => setError((e as Error).message))
          }
        >
          <Icon name="pip" size={13} /> 小窓で再生
        </button>
        <button className={`btn ghost small ${showPlaylist ? "active" : ""}`} onClick={() => setShowPlaylist((v) => !v)}>
          プレイリスト
        </button>
      </div>
      {showPlaylist ? <MediaPlaylist playlist={playlist} currentPath={entry.path} onPick={onPlayEntry} /> : null}
      {spectrogram ? (
        <div className="spec-wrap">
          <canvas ref={specRef} className="spectrogram" />
          <p className="muted small">先頭20秒のスペクトログラム（簡易表示）</p>
        </div>
      ) : null}
      {decoded ? (
        <div className="media-facts">
          <span>{formatNumber(decoded.sampleRate)} Hz</span>
          <span>{decoded.channels === 1 ? "モノラル" : `${decoded.channels}ch`}</span>
          <span>{formatDuration(decoded.duration)}</span>
          <span>{entry.ext.toUpperCase()}</span>
          <span>{formatBytes(entry.size)}</span>
        </div>
      ) : null}
      {isDesktop ? (
        <div className="media-tools">
          <div className="media-tool-row">
            <label>クリップ開始(秒)</label>
            <input type="number" min={0} step={0.1} value={clipStart} onChange={(e) => setClipStart(Number(e.target.value))} />
            <label>終了(秒)</label>
            <input type="number" min={0} step={0.1} value={clipEnd} onChange={(e) => setClipEnd(Number(e.target.value))} />
            <button className="btn small" disabled={busy} onClick={async () => {
              setBusy(true); setMsg("クリップ中…");
              const off = api.onMediaProgress?.((p) => setMsg(p.msg));
              try {
                const base = entry.name.replace(/\.[^.]+$/, "");
                const dest = await api.pickSaveFile("クリップを保存", `${base}_clip.mp3`, [{ name: "MP3 音声", extensions: ["mp3"] }]);
                if (!dest) { setMsg(null); return; }
                if ((await api.mediaTools()).ffmpeg) {
                  await api.clipAudio({ path: entry.path, start: clipStart, end: clipEnd, dest });
                  setMsg("保存しました");
                } else {
                  const blob = await clipAudio(api.fileUrl(entry.path), clipStart, clipEnd, (m) => setMsg(m));
                  const ext = suggestedExt(blob.type);
                  const b64 = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
                  await api.writeFile(dest.replace(/\.mp3$/i, `.${ext}`), b64);
                  setMsg("保存しました");
                }
              } catch (e) { setMsg((e as Error).message); } finally { off?.(); setBusy(false); }
            }}>クリップを保存</button>
          </div>
          {msg ? <div className="media-tool-progress">{msg}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ text
function TextPreview({ entry }: { entry: FileEntry }) {
  const api = useStudio((s) => s.api)!;
  const [state, setState] = useState<{ text: string; truncated: boolean; error?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    setState(null);
    setEditing(false);
    api
      .readText(entry.path)
      .then((r) => alive && setState({ text: r.text, truncated: r.truncated }))
      .catch((err) => alive && setState({ text: "", truncated: false, error: (err as Error).message }));
    return () => {
      alive = false;
    };
  }, [api, entry.path]);

  if (!state) return <div className="media-loading"><span className="spinner" /> 読み込み中…</div>;
  if (state.error) return <div className="media-error">{state.error}</div>;

  const lines = state.text.split("\n");
  const copy = async () => { try { await navigator.clipboard.writeText(state.text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* */ } };
  const startEdit = () => {
    setDraft(state.text);
    setEditing(true);
  };
  const cancelEdit = () => {
    setEditing(false);
    setDraft("");
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.writeText(entry.path, draft);
      setState({ text: draft, truncated: false });
      setEditing(false);
      useStudio.getState().toast("テキストを保存しました", "success");
      void useStudio.getState().reload();
    } catch (err) {
      useStudio.getState().toast(`保存に失敗しました: ${(err as Error).message}`, "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="text-preview">
      <div className="text-preview-bar">
        {editing ? (
          <>
            <span className="muted tiny">編集中 · Ctrl+S で保存</span>
            <span className="spacer" />
            <button className="btn primary small" disabled={saving} onClick={() => void save()}>
              {saving ? <span className="spinner tiny" /> : null} 保存
            </button>
            <button className="btn ghost small" disabled={saving} onClick={cancelEdit}>
              キャンセル
            </button>
          </>
        ) : (
          <>
            <span className="spacer" />
            <button className="btn ghost small" disabled={state.truncated} title={state.truncated ? "先頭のみ表示しているため編集できません" : "このテキストを編集"} onClick={startEdit}>
              <Icon name="edit" size={12} /> 編集
            </button>
            <button className="btn ghost small" onClick={() => void copy()}>{copied ? "コピーしました" : "コピー"}</button>
          </>
        )}
      </div>
      {state.truncated ? <div className="notice">大きいファイルのため先頭のみ表示しています</div> : null}
      {editing ? (
        <textarea
          className="text-editor"
          autoFocus
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelEdit();
            }
          }}
        />
      ) : (
        <div className="code-lines" style={{ userSelect: "text", WebkitUserSelect: "text" }}>
          {lines.slice(0, 4000).map((line, i) => (
            <div className="code-line" key={i}>
              <span className="line-no">{i + 1}</span>
              <span className="line-text" style={{ userSelect: "text", WebkitUserSelect: "text" }}>{line || " "}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 3D
function ModelPreview({ entry }: { entry: FileEntry }) {
  const api = useStudio((s) => s.api)!;
  const [stats, setStats] = useState<{ meshes?: number; materials?: number; nodes?: number; animations?: number; triangles?: number; vertices?: number } | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    let alive = true;
    setStats(null);
    setNote("");
    const ext = entry.ext;
    const run = async () => {
      try {
        if (ext === "glb" || ext === "gltf") {
          if (entry.size > 120 * 1024 * 1024) {
            setNote("ファイルが大きいため構造解析を省略しました");
            return;
          }
          const res = await fetch(api.fileUrl(entry.path));
          const buf = await res.arrayBuffer();
          let json: Record<string, unknown> | null = null;
          if (ext === "glb") {
            const view = new DataView(buf);
            const magic = view.getUint32(0, true);
            if (magic !== 0x46546c67) throw new Error("GLBヘッダーが不正です");
            let offset = 12;
            while (offset < buf.byteLength) {
              const len = view.getUint32(offset, true);
              const type = view.getUint32(offset + 4, true);
              if (type === 0x4e4f534a) {
                json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, offset + 8, len)));
                break;
              }
              offset += 8 + len;
            }
          } else {
            json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf).subarray(0, Math.min(buf.byteLength, 8_000_000))));
          }
          if (json && alive) {
            const j = json as {
              meshes?: unknown[];
              materials?: unknown[];
              nodes?: unknown[];
              animations?: unknown[];
              accessors?: { count?: number }[];
            };
            setStats({
              meshes: j.meshes?.length ?? 0,
              materials: j.materials?.length ?? 0,
              nodes: j.nodes?.length ?? 0,
              animations: j.animations?.length ?? 0,
            });
            setNote("glTF構造を解析しました（プレビュー描画は未実装）");
          }
        } else if (ext === "stl") {
          const binary = entry.size > 84;
          setStats({ triangles: Math.max(0, Math.round((entry.size - 84) / 50)) });
          setNote(binary ? "バイナリSTLの三角形数をサイズから推定" : "STLファイル");
        } else if (ext === "obj") {
          const { text } = await api.readText(entry.path);
          const vertices = (text.match(/^v\s/gm) || []).length;
          const triangles = (text.match(/^f\s/gm) || []).length;
          setStats({ vertices, triangles });
          setNote("OBJの先頭400KBから集計");
        } else {
          setNote(`${ext.toUpperCase()} はメタデータ表示のみ対応しています`);
        }
      } catch (err) {
        setNote((err as Error).message);
      }
    };
    if (isDesktop) void run();
    else setNote("3Dファイルの解析はデスクトップ版で動作します");
    return () => {
      alive = false;
    };
  }, [api, entry.path, entry.ext, entry.size]);

  return (
    <div className="model-preview">
      <div className="model-art" style={{ borderColor: KIND_COLOR.model3d }}>
        <span>{KIND_GLYPH.model3d}</span>
        <strong>{entry.ext.toUpperCase()}</strong>
      </div>
      {stats ? (
        <div className="model-stats">
          {stats.meshes != null ? <InfoRow label="メッシュ" value={formatNumber(stats.meshes)} /> : null}
          {stats.materials != null ? <InfoRow label="マテリアル" value={formatNumber(stats.materials)} /> : null}
          {stats.nodes != null ? <InfoRow label="ノード" value={formatNumber(stats.nodes)} /> : null}
          {stats.animations != null ? <InfoRow label="アニメーション" value={formatNumber(stats.animations)} /> : null}
          {stats.triangles ? <InfoRow label="三角形" value={`≈ ${formatNumber(stats.triangles)}`} /> : null}
          {stats.vertices ? <InfoRow label="頂点" value={`≈ ${formatNumber(stats.vertices)}`} /> : null}
        </div>
      ) : null}
      {note ? <p className="muted small">{note}</p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ subfolders
/** Folders inside the selected folder, shown under its file information. */
function SubfolderList({ entry }: { entry: FileEntry }) {
  const api = useStudio((s) => s.api);
  const epoch = useStudio((s) => s.thumbEpoch);
  const [entries, setEntries] = useState<FileEntry[] | null>(null);

  useEffect(() => {
    if (!api || !entry.isDir) return;
    let alive = true;
    setEntries(null);
    void api
      .list(entry.path, { offset: 0, limit: 400, sort: "name", order: "asc" })
      .then((res) => {
        if (alive) setEntries(res.entries.filter((e) => e.isDir));
      })
      .catch(() => {
        if (alive) setEntries([]);
      });
    return () => {
      alive = false;
    };
  }, [api, entry.isDir, entry.path, epoch]);

  if (!entry.isDir) return null;
  if (!entries) return <p className="muted small">読み込み中…</p>;
  if (!entries.length) return <p className="muted small">サブフォルダはありません。</p>;
  return (
    <div className="subfolder-list">
      {entries.map((e) => (
        <button
          key={e.path}
          className="subfolder-row"
          title={e.path}
          onClick={() => void useStudio.getState().openFolder(e.path)}
        >
          <Icon name="folder" size={12} />
          <span className="subfolder-name">{e.name}</span>
          <span className="subfolder-path">{e.path}</span>
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ panel
export function PreviewPanel() {
  const listing = useStudio((s) => s.listing);
  const selection = useStudio((s) => s.selection);
  const tagsMap = useStudio((s) => s.tags);
  const api = useStudio((s) => s.api);
  const boot = useStudio((s) => s.boot);
  const [insight, setInsight] = useState<{ summary: string; model: string; confidence: number | null } | null>(null);
  const [tagDraft, setTagDraft] = useState("");
  const [pdfFull, setPdfFull] = useState(false);
  // Height of the PDF viewer. Dragging the bar between the viewer and the file
  // details changes it, so the details never stay half hidden.
  const [pdfHeight, setPdfHeight] = useState<number | null>(null);
  const [pdfDragging, setPdfDragging] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pdfDrag = useRef(false);
  // Chromium's built-in PDF viewer cannot read files through the custom appfile://
  // protocol (it only renders its placeholder CSS), so fetch the bytes and hand
  // the viewer a blob: URL instead.
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [autoPlayPath, setAutoPlayPath] = useState<string | null>(null);

  const entry: FileEntry | null = useMemo(() => {
    const path = selection[selection.length - 1];
    return path ? listing.entries.find((e) => e.path === path) || null : null;
  }, [selection, listing.entries]);

  // Video and audio files in the same folder make a playlist (MIDI uses its own view).
  const mediaPlaylist = useMemo(
    () =>
      listing.entries.filter(
        (e) =>
          !e.isDir &&
          (e.kind === "video" || (e.kind === "audio" && e.ext !== "mid" && e.ext !== "midi")),
      ),
    [listing.entries],
  );
  const playMedia = useCallback((path: string) => {
    setAutoPlayPath(path);
    useStudio.getState().select(path);
  }, []);

  useEffect(() => {
    if (!api || entry?.ext !== "pdf") {
      setPdfUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setPdfError(null);
      return;
    }
    let alive = true;
    let objectUrl: string | null = null;
    setPdfError(null);
    setPdfUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    (async () => {
      try {
        const res = await fetch(api.fileUrl(entry.path));
        if (!res.ok) throw new Error("PDFを読み込めませんでした");
        const blob = await res.blob();
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setPdfUrl(objectUrl);
      } catch (err) {
        if (alive) setPdfError((err as Error).message);
      }
    })();
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, entry?.path, entry?.ext]);

  useEffect(() => {
    if (!api || !entry || entry.isDir) {
      setInsight(null);
      return;
    }
    let alive = true;
    api
      .insight(entry.path)
      .then((v) => alive && setInsight(v ? { summary: v.summary, model: v.model, confidence: v.confidence } : null))
      .catch(() => alive && setInsight(null));
    return () => {
      alive = false;
    };
  }, [api, entry]);

  useEffect(() => {
    setPdfFull(false);
    setPdfHeight(null);
    setRenaming(false);
  }, [entry?.path]);

  // Drag the bar below the PDF viewer to resize it (120px minimum for each side).
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const body = bodyRef.current;
      if (!pdfDrag.current || !body) return;
      const rect = body.getBoundingClientRect();
      const max = Math.max(140, rect.height - 120);
      setPdfHeight(Math.min(Math.max(e.clientY - rect.top, 120), max));
    };
    const onUp = () => {
      if (!pdfDrag.current) return;
      pdfDrag.current = false;
      setPdfDragging(false);
      document.body.style.cursor = "";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  // Escape leaves the in-app full-screen PDF view before anything else reacts to it.
  useEffect(() => {
    if (!pdfFull) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setPdfFull(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pdfFull]);

  if (!entry) {
    return (
      <div className="preview-empty">
        <Icon name="layers" size={30} />
        <h3>プレビュー</h3>
        <p>ファイルを選択すると、画像・動画・音声・PDF・テキスト・3Dの内容をここで確認できます。</p>
        <div className="preview-hints">
          <span>Space: 拡大表示</span>
          <span>← →: 前後のファイル</span>
          <span>Ctrl+Shift+A: AI解析</span>
        </div>
      </div>
    );
  }

  const tags = tagsMap[entry.path] || [];
  const startRename = () => {
    setRenameDraft(entry.name);
    setRenaming(true);
  };
  const commitRename = async () => {
    setRenaming(false);
    const name = renameDraft.trim();
    if (!name || name === entry.name || !api) return;
    try {
      const dest = await api.rename(entry.path, name);
      useStudio.getState().toast("名前を変更しました", "success");
      await useStudio.getState().reload();
      if (dest) useStudio.getState().select(dest);
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    }
  };
  // PDF on desktop uses a two-part layout: viewer on top, details below, with a drag bar.
  const isPdfSplit = entry.ext === "pdf" && isDesktop;
  const related = entry.isDir
    ? []
    : listing.entries
        .filter((e) => !e.isDir && e.path !== entry.path && e.name.slice(0, 4).toLowerCase() === entry.name.slice(0, 4).toLowerCase())
        .slice(0, 6);

  return (
    <div className="preview">
      <div className="preview-head">
        <div className="preview-title">
          <span className="kind-dot" style={{ background: KIND_COLOR[entry.kind] }} />
          {renaming ? (
            <input
              className="rename-input preview-name-input"
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitRename();
                if (e.key === "Escape") setRenaming(false);
              }}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="preview-name" title={`${entry.name}（ダブルクリックで名前変更）`} onDoubleClick={startRename}>
              {entry.name}
            </span>
          )}
        </div>
        <div className="preview-actions">
          <button className="icon-btn" title="パスをコピー" onClick={() => void useStudio.getState().copyPath(entry.path)}>
            <Icon name="copy" size={14} />
          </button>
          <button className="icon-btn" title="既定のアプリで開く" onClick={() => void api?.openPath(entry.path)}>
            <Icon name="external" size={14} />
          </button>
          <button className="icon-btn" title="エクスプローラーで表示" onClick={() => void api?.revealPath(entry.path)}>
            <Icon name="folder" size={14} />
          </button>
          {entry.ext === "pdf" && isDesktop ? (
            <button className="icon-btn" title="全画面で表示" onClick={() => setPdfFull(true)}>
              <Icon name="fullscreen" size={14} />
            </button>
          ) : null}
          {!entry.isDir ? (
            <button className="icon-btn" title="AIで解析" onClick={() => void useStudio.getState().analyzeFiles([entry.path])}>
              <Icon name="sparkles" size={14} />
            </button>
          ) : null}
        </div>
      </div>

      <div className={`preview-body ${isPdfSplit ? "pdf-body" : ""}`} ref={bodyRef}>
        {entry.kind === "image" ? (
          SHELL_IMAGE_EXT.has(entry.ext) ? <ShellImagePreview entry={entry} /> : <ImagePreview entry={entry} />
        ) : null}
        {entry.kind === "video" ? (
          <VideoPreview
            entry={entry}
            playlist={mediaPlaylist}
            onPlayEntry={playMedia}
            autoPlay={autoPlayPath === entry.path}
          />
        ) : null}
        {entry.kind === "audio" && entry.ext === "mid" || entry.kind === "audio" && entry.ext === "midi" ? (
          <MidiPreview entry={entry} />
        ) : null}
        {entry.kind === "audio" && entry.ext !== "mid" && entry.ext !== "midi" ? (
          <AudioPreview
            entry={entry}
            playlist={mediaPlaylist}
            onPlayEntry={playMedia}
            autoPlay={autoPlayPath === entry.path}
          />
        ) : null}
        {entry.kind === "model3d" ? <ModelPreview entry={entry} /> : null}
        {entry.ext === "pdf" ? (
          isDesktop ? (
            <>
              <div
                className={`pdf-wrap ${pdfDragging ? "dragging" : ""}`}
                style={pdfHeight != null ? { height: pdfHeight } : undefined}
              >
                {pdfError ? (
                  <div className="media-error">{pdfError}</div>
                ) : pdfUrl ? (
                  <iframe className="pdf-frame" src={pdfUrl} title={entry.name} />
                ) : (
                  <div className="media-loading"><span className="spinner" /> PDFを読み込み中…</div>
                )}
                <button className="pdf-expand" title="全画面で表示" onClick={() => setPdfFull(true)}>
                  <Icon name="fullscreen" size={13} /> 全画面
                </button>
              </div>
              <div
                className="v-splitter"
                role="separator"
                aria-orientation="horizontal"
                aria-label="PDFプレビューと詳細の境界（ドラッグで高さを変更）"
                title="ドラッグで高さを変更（ダブルクリックで戻す）"
                onPointerDown={(e) => {
                  e.preventDefault();
                  pdfDrag.current = true;
                  setPdfDragging(true);
                  document.body.style.cursor = "row-resize";
                }}
                onDoubleClick={() => setPdfHeight(null)}
              />
            </>
          ) : (
            <div className="media-error">PDFプレビューはデスクトップ版で利用できます</div>
          )
        ) : null}
        {entry.ext === "ipynb" ? <NotebookPreview entry={entry} /> : null}
        {["code", "document"].includes(entry.kind) && entry.ext !== "pdf" && entry.ext !== "ipynb" ? <TextPreview entry={entry} /> : null}
        {entry.isDir || ["other", "archive"].includes(entry.kind) ? (
          <div className="generic-preview">
            <div className="generic-glyph" style={{ color: KIND_COLOR[entry.kind] }}>
              {entry.isDir ? "📁" : KIND_GLYPH[entry.kind] || "📦"}
            </div>
            <span className="generic-kind">{entry.isDir ? "フォルダ" : `${kindLabel(entry.kind)} · ${entry.ext.toUpperCase() || "—"}`}</span>
            <span className="muted">{formatBytes(entry.size)}</span>
            {entry.kind === "archive" && isDesktop ? (
              <button className="btn small" onClick={() => void useStudio.getState().extractArchives([entry.path])}>
                <Icon name="archive" size={13} /> ここに展開
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="preview-details">
        <div className="preview-section">
          <h4>ファイル情報</h4>
          <InfoRow label="サイズ" value={entry.isDir ? "—" : formatBytes(entry.size)} />
          <InfoRow label="種類" value={kindLabel(entry.kind)} />
          <InfoRow label="拡張子" value={entry.ext ? `.${entry.ext}` : "—"} />
          <InfoRow label="作成日時" value={formatDate(entry.ctime)} />
          <InfoRow label="更新日時" value={formatDate(entry.mtime)} />
          <InfoRow
            label="パス"
            mono
            value={
              <span className="path-copy">
                <span className="path-text">{entry.path}</span>
                <button
                  className="icon-btn tiny"
                  title="パスをコピー"
                  aria-label="パスをコピー"
                  onClick={() => void useStudio.getState().copyPath(entry.path)}
                >
                  <Icon name="copy" size={12} />
                </button>
              </span>
            }
          />
          {entry.error ? <InfoRow label="状態" value={<span className="warn">{entry.error}</span>} /> : null}
        </div>

        {entry.isDir ? (
          <div className="preview-section">
            <h4>サブフォルダ</h4>
            <SubfolderList entry={entry} />
          </div>
        ) : null}

        <div className="preview-section">
          <h4>タグ</h4>
          <div className="tag-cloud">
            {tags.map((t) => (
              <span key={`${t.tag}-${t.source}`} className={`tag-chip ${t.source}`}>
                {t.source === "ai" ? "✦" : ""}
                {t.tag}
                <button
                  className="tag-x"
                  title={t.source === "ai" ? "AIタグを削除" : "タグを削除"}
                  onClick={() => void useStudio.getState().removeTag(t.tag, entry.path)}
                >
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
            {!tags.length ? <span className="muted small">タグなし</span> : null}
          </div>
          <form
            className="tag-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!tagDraft.trim()) return;
              void useStudio.getState().addTag(tagDraft.trim(), [entry.path]);
              setTagDraft("");
            }}
          >
            <input value={tagDraft} placeholder="タグを追加（#は不要）" onChange={(e) => setTagDraft(e.target.value)} />
            <button className="btn ghost small" type="submit">
              追加
            </button>
          </form>
        </div>

        <div className="preview-section">
          <h4>
            AI解析 <span className="ai-mark">✦ AIによる推定</span>
          </h4>
          {insight ? (
            <>
              <p className="ai-summary">{insight.summary || "（説明なし）"}</p>
              <p className="muted small">
                モデル: {insight.model || "—"}
                {insight.confidence != null ? ` · 確信度 ${Math.round(insight.confidence * 100)}%` : ""}
              </p>
            </>
          ) : (
            <p className="muted small">
              まだ解析されていません。「✦」ボタンでこのファイルをAI解析できます。
              {boot?.providers.length ? "" : "（設定 → AI でプロバイダーを追加してください）"}
            </p>
          )}
        </div>

        {related.length ? (
          <div className="preview-section">
            <h4>
              関連ファイル候補 <span className="ai-mark">名前の類似から推定</span>
            </h4>
            <div className="related-list">
              {related.map((r) => (
                <button key={r.path} className="related-item" onClick={() => useStudio.getState().select(r.path)}>
                  <span>{KIND_GLYPH[r.kind] || "📦"}</span>
                  <span className="related-name">{r.name}</span>
                  <span className="muted small">{formatBytes(r.size)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        </div>
      </div>

      {pdfFull && entry.ext === "pdf" && isDesktop ? (
        <div className="pdf-fullscreen" role="dialog" aria-label={`${entry.name} を全画面で表示`}>
          <div className="pdf-fullscreen-bar">
            <span className="lightbox-name">{entry.name}</span>
            <div className="lightbox-tools">
              <button className="icon-btn" title="既定のアプリで開く" onClick={() => void api?.openPath(entry.path)}>
                <Icon name="external" size={15} />
              </button>
              <button className="icon-btn" title="閉じる (Esc)" onClick={() => setPdfFull(false)}>
                <Icon name="x" size={16} />
              </button>
            </div>
          </div>
          <iframe className="pdf-frame full" src={pdfUrl || undefined} title={entry.name} />
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ lightbox
export function ImageLightbox() {
  const path = useStudio((s) => s.lightboxPath);
  const api = useStudio((s) => s.api);
  const entries = useStudio((s) => s.listing.entries);
  const images = useMemo(
    () => entries.filter((e) => e.kind === "image" && !SHELL_IMAGE_EXT.has(e.ext)),
    [entries],
  );
  const [zoom, setZoom] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);

  const index = images.findIndex((e) => e.path === path);

  const move = useCallback(
    (delta: number) => {
      if (!images.length) return;
      const next = images[(index + delta + images.length) % images.length];
      useStudio.getState().select(next.path);
      useStudio.getState().setLightbox(next.path);
      setZoom(1);
      setRotate(0);
      setOffset({ x: 0, y: 0 });
    },
    [images, index],
  );

  useEffect(() => {
    if (!path) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStudio.getState().setLightbox(null);
      if (e.key === "ArrowRight") move(1);
      if (e.key === "ArrowLeft") move(-1);
      if (e.key === "+" || e.key === "=") setZoom((z) => Math.min(8, z * 1.2));
      if (e.key === "-") setZoom((z) => Math.max(0.1, z / 1.2));
      if (e.key === "0") {
        setZoom(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [path, move]);

  useEffect(() => {
    setZoom(1);
    setRotate(0);
    setOffset({ x: 0, y: 0 });
  }, [path]);

  if (!path || !api) return null;
  const file = images.find((e) => e.path === path);

  return (
    <div className="lightbox" onClick={() => useStudio.getState().setLightbox(null)}>
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="lightbox-name">{file?.name || path}</span>
        <div className="lightbox-tools">
          <button className="icon-btn" onClick={() => setZoom((z) => Math.max(0.1, z / 1.2))} title="縮小 (-)">
            <Icon name="zoomOut" size={15} />
          </button>
          <span className="mono small">{Math.round(zoom * 100)}%</span>
          <button className="icon-btn" onClick={() => setZoom((z) => Math.min(8, z * 1.2))} title="拡大 (+)">
            <Icon name="zoomIn" size={15} />
          </button>
          <button className="btn ghost small" onClick={() => setZoom(1)} title="100%">
            100%
          </button>
          <button
            className="btn ghost small"
            onClick={() => {
              setZoom(1);
              setOffset({ x: 0, y: 0 });
              setRotate(0);
            }}
          >
            フィット
          </button>
          <button className="icon-btn" onClick={() => setRotate((r) => (r + 90) % 360)} title="回転">
            <Icon name="rotate" size={15} />
          </button>
          <span className="small muted">
            {index + 1} / {images.length}
          </span>
          <button className="icon-btn" onClick={() => useStudio.getState().setLightbox(null)} title="閉じる (Esc)">
            <Icon name="x" size={16} />
          </button>
        </div>
      </div>
      <div
        className="lightbox-stage"
        onMouseDown={(e) => {
          press.current = { x: e.clientX, y: e.clientY };
          moved.current = false;
          drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
        }}
        onMouseMove={(e) => {
          if (!drag.current) return;
          if (press.current && (Math.abs(e.clientX - press.current.x) > 4 || Math.abs(e.clientY - press.current.y) > 4)) {
            moved.current = true;
          }
          setOffset({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
        }}
        onMouseUp={() => {
          drag.current = null;
        }}
        onMouseLeave={() => {
          drag.current = null;
        }}
        onClick={(e) => {
          // Clicking beside the image closes the full-screen view; clicking the image
          // itself (or a drag) keeps it open.
          if (e.target === e.currentTarget) {
            if (!moved.current) useStudio.getState().setLightbox(null);
            return;
          }
          e.stopPropagation();
        }}
        onWheel={(e) => {
          e.preventDefault();
          setZoom((z) => Math.min(8, Math.max(0.1, z * (e.deltaY < 0 ? 1.1 : 0.9))));
        }}
      >
        <img
          src={api.fileUrl(path)}
          alt={file?.name || ""}
          draggable={false}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom}) rotate(${rotate}deg)` }}
        />
      </div>
      <button className="lightbox-nav prev" onClick={(e) => { e.stopPropagation(); move(-1); }} title="前へ">
        <Icon name="back" size={22} />
      </button>
      <button className="lightbox-nav next" onClick={(e) => { e.stopPropagation(); move(1); }} title="次へ">
        <Icon name="forward" size={22} />
      </button>
    </div>
  );
}
