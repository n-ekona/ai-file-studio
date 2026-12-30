import type { FileEntry } from "../lib/types";
import { Icon } from "./icons";

/** Small glyph that tells video, MIDI and audio entries apart in the playlist. */
export function mediaKindGlyph(e: FileEntry): string {
  if (e.kind === "video") return "🎬";
  if (e.ext === "mid" || e.ext === "midi") return "🎹";
  return "🎵";
}

export function MediaPlaylist({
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
            <span className="media-playlist-kind">{mediaKindGlyph(e)}</span>
            <span className="media-playlist-name">{e.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
