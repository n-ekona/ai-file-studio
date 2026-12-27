import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { formatDuration } from "../lib/format";

/**
 * Small always-on-top video/audio player (picture-in-picture). It runs in its own
 * frameless BrowserWindow created by electron/main.mjs ("pip:open"), with
 * ?mini=video|audio&p=<path> in the URL.
 */
export function MiniPlayer({ kind, path }: { kind: "video" | "audio"; path: string }) {
  const url = window.api ? window.api.fileUrl(path) : "";
  const name = path.split(/[\\/]/).pop() || path;
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [uiVisible, setUiVisible] = useState(true);
  const hideTimer = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = name;
    document.documentElement.dataset.mini = "1";
  }, [name]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.volume = volume;
  }, [volume]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.loop = loop;
  }, [loop]);

  /** Show the bars and restart the auto-hide timer (hidden 2.6 s after the last move). */
  const wake = () => {
    setUiVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setUiVisible(false), 2600);
  };

  useEffect(() => {
    wake();
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, []);

  const sleepUi = () => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setUiVisible(false);
  };

  const toggle = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.paused) {
      void media.play().catch(() => setError("このファイルを再生できません（コーデック非対応の可能性）"));
    } else {
      media.pause();
    }
  };

  const seekBy = (delta: number) => {
    const media = mediaRef.current;
    if (!media) return;
    media.currentTime = Math.max(0, Math.min(media.duration || 0, media.currentTime + delta));
  };

  // Keyboard: Space play/pause, ←/→ seek 5 s, ↑/↓ volume, L loop, Esc close the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const media = mediaRef.current;
      wake();
      if (e.key === "Escape") {
        e.preventDefault();
        window.close();
        return;
      }
      if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        toggle();
        return;
      }
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        setLoop((v) => !v);
        return;
      }
      if (!media) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekBy(-5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekBy(5);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setVolume((v) => Math.min(1, Math.round((v + 0.05) * 100) / 100));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setVolume((v) => Math.max(0, Math.round((v - 0.05) * 100) / 100));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const common = {
    src: url,
    autoPlay: true,
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      setDuration(e.currentTarget.duration || 0);
    },
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => setTime(e.currentTarget.currentTime),
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onError: () => setError("このファイルを読み込めません（コーデック非対応の可能性）"),
  };

  return (
    <div
      className={`mini-player ${kind} ${uiVisible ? "" : "ui-hidden"}`}
      onPointerEnter={wake}
      onPointerMove={wake}
      onPointerLeave={sleepUi}
    >
      <div className="mini-bar">
        <span className="mini-title" title={name}>
          {kind === "video" ? "🎬" : "🎵"} {name}
        </span>
        <button className="mini-close" title="閉じる (Esc)" onClick={() => window.close()}>
          <Icon name="x" size={13} />
        </button>
      </div>

      <div className={`mini-stage ${kind}`} onClick={toggle}>
        {kind === "video" ? (
          <video
            ref={mediaRef as React.RefObject<HTMLVideoElement>}
            playsInline
            {...common}
          />
        ) : (
          <>
            <audio ref={mediaRef as React.RefObject<HTMLAudioElement>} {...common} />
            <div className="mini-audio-art">
              <Icon name={playing ? "pause" : "play"} size={26} />
            </div>
          </>
        )}
        {error ? <div className="mini-error">{error}</div> : null}
      </div>

      <div className="mini-controls">
        <button className="mini-play" onClick={toggle} title={playing ? "一時停止 (Space)" : "再生 (Space)"}>
          <Icon name={playing ? "pause" : "play"} size={14} />
        </button>
        <span className="mini-time">{formatDuration(time)}</span>
        <input
          className="mini-seek"
          type="range"
          min={0}
          max={duration || 0}
          step={0.01}
          value={Math.min(time, duration || 0)}
          onChange={(e) => {
            const media = mediaRef.current;
            if (media) media.currentTime = Number(e.target.value);
          }}
        />
        <span className="mini-time">{formatDuration(duration)}</span>
        <div className="mini-vol" title="音量">
          <button
            className="mini-icon"
            title={volume === 0 ? "ミュート解除" : "ミュート"}
            onClick={() => setVolume((v) => (v === 0 ? 1 : 0))}
          >
            <Icon name="wifi" size={12} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
          />
        </div>
        <select
          className="mini-speed"
          value={speed}
          title="再生速度"
          onChange={(e) => setSpeed(Number(e.target.value))}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <button
          className={`mini-icon ${loop ? "active" : ""}`}
          title={loop ? "ループ再生を解除 (L)" : "ループ再生 (L)"}
          aria-pressed={loop}
          onClick={() => setLoop((v) => !v)}
        >
          <Icon name="loop" size={13} />
        </button>
      </div>
    </div>
  );
}
