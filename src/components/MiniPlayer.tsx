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
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = name;
    document.documentElement.dataset.mini = "1";
  }, [name]);

  const toggle = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.paused) {
      void media.play().catch(() => setError("このファイルを再生できません（コーデック非対応の可能性）"));
    } else {
      media.pause();
    }
  };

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
    <div className={`mini-player ${kind}`}>
      <div className="mini-bar">
        <span className="mini-title" title={name}>
          {kind === "video" ? "🎬" : "🎵"} {name}
        </span>
        <button className="mini-close" title="閉じる" onClick={() => window.close()}>
          <Icon name="x" size={13} />
        </button>
      </div>

      <div className={`mini-stage ${kind}`} onClick={kind === "video" ? toggle : undefined}>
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
        <button className="mini-play" onClick={toggle} title={playing ? "一時停止" : "再生"}>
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
      </div>
    </div>
  );
}
