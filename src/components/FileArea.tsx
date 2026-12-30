import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { FileEntry } from "../lib/types";
import { formatBytes, formatDate, formatDuration, formatRelative, KIND_COLOR, kindLabel } from "../lib/format";
import { Icon, KIND_GLYPH } from "./icons";
import { useMediaMeta } from "../lib/useMediaMeta";
import { useAudioPeaks } from "../lib/useAudioPeaks";
import { isDesktop } from "../lib/bridge";
import { pdfThumb } from "../lib/pdfThumb";

const thumbCache = new Map<string, string>();
const thumbInflight = new Map<string, Promise<string>>();
const folderPreviewCache = new Map<string, { at: number; urls: string[] }>();
const folderPreviewInflight = new Map<string, Promise<string[]>>();
const FOLDER_PREVIEW_TTL = 120_000;
// Only the tiles near the viewport keep a preview: scrolling a big folder must not
// grow these maps (and the JPEG thumbnails they hold) for the whole session.
const THUMB_CACHE_MAX = 140;
const FOLDER_PREVIEW_CACHE_MAX = 36;

/** Insert into a Map and drop the oldest keys past `max` (simple FIFO, no timers). */
function capSet<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value as K | undefined;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** A global marker while a drag runs, so every tile shows the grabbing cursor. */
const markDragCursor = (on: boolean) => {
  if (on) document.body.dataset.dragging = "1";
  else delete document.body.dataset.dragging;
};

/** A few thumbnails from inside a folder, so it previews itself without being opened. */
function useFolderPreview(entry: FileEntry, thumbSize: number) {
  const api = useStudio((s) => s.api);
  const epoch = useStudio((s) => s.thumbEpoch);
  // Each mosaic cell is about half the tile, so request only the pixels it shows.
  const dpr = window.devicePixelRatio || 1;
  const px = Math.min(512, Math.max(64, Math.round((thumbSize * dpr) / 2)));
  const cacheKey = `${entry.path}|${epoch}|${px}`;
  const [urls, setUrls] = useState<string[]>(() => folderPreviewCache.get(cacheKey)?.urls ?? []);

  useEffect(() => {
    if (!api || !entry.isDir) return;
    const hit = folderPreviewCache.get(cacheKey);
    if (hit && Date.now() - hit.at < FOLDER_PREVIEW_TTL) {
      setUrls(hit.urls);
      return;
    }
    if (hit) setUrls(hit.urls);
    let alive = true;
    let req = folderPreviewInflight.get(cacheKey);
    if (!req) {
      req = api
        .folderPreview(entry.path, { limit: 4, force: epoch > 0, px })
        .then((list) => list.map((t) => `${api.fileUrl(t.path)}&v=${entry.mtime}`))
        .catch(() => []);
      folderPreviewInflight.set(cacheKey, req);
    }
    req
      .then((next) => {
        capSet(folderPreviewCache, cacheKey, { at: Date.now(), urls: next }, FOLDER_PREVIEW_CACHE_MAX);
        if (alive) setUrls(next);
      })
      .finally(() => folderPreviewInflight.delete(cacheKey));
    return () => {
      alive = false;
    };
  }, [api, entry.isDir, entry.path, entry.mtime, epoch, cacheKey, px]);

  return urls;
}

function useThumb(entry: FileEntry, thumbSize: number) {
  const api = useStudio((s) => s.api);
  const epoch = useStudio((s) => s.thumbEpoch);
  // Ask for the pixels the tile actually shows (CSS size × device pixel ratio),
  // so a small tile does not decode and hold a much larger thumbnail.
  const dpr = window.devicePixelRatio || 1;
  const shown = Math.max(32, thumbSize || 256);
  const px = Math.min(1024, Math.max(64, Math.round(shown * dpr)));
  // mtime alone is not enough: a file restored from a backup or an archive keeps its old
  // timestamp, so the size and the reload epoch take part in the key as well.
  const key = `${entry.path}|${entry.mtime}|${entry.size}|${px}|${epoch}`;
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(key) ?? null);

  useEffect(() => {
    if (!api || entry.isDir) return;
    // PDFs are kind "document", but Windows can render their first page.
    if (["audio", "code", "document", "archive", "other"].includes(entry.kind) && entry.ext !== "pdf") return;
    const hit = thumbCache.get(key);
    if (hit) {
      setUrl(hit);
      return;
    }
    let alive = true;
    // A tile that scrolls out of view cancels its PDF render, so the PDFs that
    // are still on screen do not wait behind work nobody can see any more.
    const ctrl = entry.ext === "pdf" ? new AbortController() : null;
    let req = thumbInflight.get(key);
    if (!req) {
      const shell = () =>
        api
          .thumb(entry.path, { mtime: entry.mtime, size: entry.size, px, force: epoch > 0 })
          // The cache file keeps its name when a file is overwritten; version the URL so
          // a reload really re-decodes the new thumbnail.
          .then((r) => `${api.fileUrl(r.path)}&v=${entry.mtime}`);
      // The Windows Shell has no PDF thumbnail provider on every machine, so the
      // first page is drawn with pdf.js. The Shell stays as the fallback.
      req = (entry.ext === "pdf"
        ? pdfThumb(api.fileUrl(entry.path), key, px, ctrl?.signal).catch((err) => {
            if (ctrl?.signal.aborted) throw err;
            return shell();
          })
        : shell()
      ).catch(() => "");
      thumbInflight.set(key, req);
    }
    req
      .then((u) => {
        if (u) capSet(thumbCache, key, u, THUMB_CACHE_MAX);
        if (alive) setUrl(u || null);
      })
      .finally(() => thumbInflight.delete(key));
    return () => {
      alive = false;
      ctrl?.abort();
    };
  }, [api, entry.path, entry.isDir, entry.kind, entry.mtime, entry.size, key]);

  return url;
}

function AudioMini({ entry, height }: { entry: FileEntry; height: number }) {
  const api = useStudio((s) => s.api);
  const url = api ? api.fileUrl(entry.path) : null;
  // Very large audio would need a big temporary decode just for a card waveform.
  const tooBig = entry.size > 60 * 1024 * 1024;
  const peaks = useAudioPeaks(isDesktop && !tooBig ? url : null, 96, entry.path);
  const points = Array.from(peaks)
    .map((p, i) => `${(i / peaks.length) * 100},${50 - p * 48}`)
    .join(" ");
  const points2 = Array.from(peaks)
    .map((p, i) => `${(i / peaks.length) * 100},${50 + p * 48}`)
    .join(" ");
  return (
    <svg className="audio-mini" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ height }}>
      <polyline points={`0,50 ${points} 100,50`} fill="rgba(201,139,255,0.55)" stroke="none" />
      <polyline points={`0,50 ${points2} 100,50`} fill="rgba(201,139,255,0.35)" stroke="none" />
    </svg>
  );
}

function FileCard({
  entry,
  selected,
  focused,
  thumbSize,
  onOpen,
  onMenu,
  onDropPaths,
}: {
  entry: FileEntry;
  selected: boolean;
  focused: boolean;
  thumbSize: number;
  onOpen: (entry: FileEntry) => void;
  onMenu: (entry: FileEntry, x: number, y: number) => void;
  onDropPaths: (paths: string[], dest: string) => void;
}) {
  const thumb = useThumb(entry, thumbSize);
  const previews = useFolderPreview(entry, thumbSize);
  const api = useStudio((s) => s.api);
  const renameTarget = useStudio((s) => s.renameTarget);
  const [renaming, setRenaming] = useState(renameTarget === entry.path);
  const [draft, setDraft] = useState(entry.name);
  const [dragOver, setDragOver] = useState(false);
  const [dragging, setDragging] = useState(false);
  const tags = useStudio((s) => s.tags[entry.path]);
  const cut = useStudio((s) => s.clipboard.cut && s.clipboard.paths.includes(entry.path));
  const mediaUrl = api && entry.kind === "video" ? api.fileUrl(entry.path) : null;
  const media = useMediaMeta(mediaUrl, "video");

  useEffect(() => {
    if (renameTarget === entry.path) {
      setRenaming(true);
      setDraft(entry.name);
    }
  }, [renameTarget, entry.path, entry.name]);

  const commit = () => {
    setRenaming(false);
    useStudio.getState().setRenameTarget(null);
    if (draft.trim() && draft !== entry.name) void useStudio.getState().renamePath(entry.path, draft.trim());
  };

  const isSelected = selected || focused;

  return (
    <div
      className={`card ${entry.isDir ? "is-dir" : ""} ${isSelected ? "selected" : ""} ${cut ? "cut" : ""} ${dragOver ? "drop" : ""} ${dragging ? "dragging" : ""}`}
      style={{ ["--thumb" as string]: `${thumbSize}px` }}
      draggable={!renaming}
      onDragStart={(e) => {
        const state = useStudio.getState();
        const paths = state.selection.includes(entry.path) ? state.selection : [entry.path];
        if (!state.selection.includes(entry.path)) state.select(entry.path);
        setDragging(true);
        markDragCursor(true);
        // Native Windows drag: other apps (Explorer, editors...) receive the real paths.
        if (api?.startDrag) {
          e.preventDefault();
          api.startDrag(paths);
          window.setTimeout(() => {
            setDragging(false);
            markDragCursor(false);
          }, 4000);
          return;
        }
        e.dataTransfer.setData("application/x-afs-paths", JSON.stringify(paths));
        e.dataTransfer.effectAllowed = "copyMove";
      }}
      onDragEnd={() => {
        setDragging(false);
        markDragCursor(false);
      }}
      onDragOver={(e) => {
        if (!entry.isDir) return;
        if (!e.dataTransfer.types.includes("application/x-afs-paths") && !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!entry.isDir) return;
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        const raw = e.dataTransfer.getData("application/x-afs-paths");
        if (raw) {
          try {
            onDropPaths(JSON.parse(raw) as string[], entry.path);
          } catch {
            /* ignore malformed drag payload */
          }
        } else if (e.dataTransfer.files.length && api) {
          const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
          if (paths.length) void useStudio.getState().movePaths(paths, entry.path, "copy");
          else {
            void (async () => {
              for (const f of Array.from(e.dataTransfer.files)) {
                try {
                  const buf = await f.arrayBuffer();
                  const bytes = new Uint8Array(buf);
                  let bin = "";
                  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
                  await api.saveDropped(entry.path, f.name || "dropped", btoa(bin));
                } catch { /* ignore */ }
              }
              void useStudio.getState().reload();
            })();
          }
        }
      }}
      onClick={(e) => {
        if (e.detail > 1) return;
        useStudio.getState().select(entry.path, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
      }}
      onDoubleClick={() => onOpen(entry)}
      onContextMenu={(e) => {
        e.preventDefault();
        const state = useStudio.getState();
        if (!state.selection.includes(entry.path)) state.select(entry.path);
        onMenu(entry, e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !renaming) onOpen(entry);
      }}
      data-path={entry.path}
      role="button"
      tabIndex={0}
      title={`${entry.name}\n${formatBytes(entry.size)} · ${formatDate(entry.mtime)}`}
    >
      <div className="card-thumb">
        {entry.isDir ? (
          <div className="folder-tile">
            {previews.length ? (
              <>
                <div className={`folder-mosaic n${previews.length}`}>
                  {previews.map((u) => (
                    <img key={u} src={u} alt="" loading="lazy" draggable={false} />
                  ))}
                </div>
                <span className="folder-badge">
                  <Icon name="folder" size={12} />
                </span>
              </>
            ) : (
              <Icon name="folder" size={Math.min(64, thumbSize * 0.36)} />
            )}
            <span className="folder-tile-name">{entry.name}</span>
          </div>
        ) : thumb ? (
          <img
            src={thumb}
            alt=""
            loading="lazy"
            draggable={false}
            className={entry.ext === "pdf" ? "pdf-page" : undefined}
          />
        ) : entry.kind === "audio" ? (
          <div className="audio-tile">
            <AudioMini entry={entry} height={Math.max(40, thumbSize * 0.42)} />
            <Icon name="play" size={16} />
          </div>
        ) : (
          <div className="glyph-tile" style={{ color: KIND_COLOR[entry.kind] }}>
            <span className="glyph">{KIND_GLYPH[entry.kind] || "📦"}</span>
            <span className="glyph-ext">{entry.ext || kindLabel(entry.kind)}</span>
          </div>
        )}

        {entry.kind === "video" ? (
          <>
            <span className="badge play-badge">
              <Icon name="play" size={11} />
            </span>
            {media?.duration ? <span className="badge duration">{formatDuration(media.duration)}</span> : null}
            {media?.width ? (
              <span className="badge resolution">
                {media.width}×{media.height}
              </span>
            ) : null}
          </>
        ) : null}
        {entry.kind === "image" || entry.kind === "model3d" ? (
          <span className="badge ext">{entry.ext.toUpperCase()}</span>
        ) : null}
        {entry.dupGroup ? <span className="badge dup">重複 {entry.dupGroup}</span> : null}
      </div>

      <div className="card-meta">
        {renaming ? (
          <input
            className="rename-input"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") {
                setRenaming(false);
                useStudio.getState().setRenameTarget(null);
              }
            }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        ) : (
          <span className="card-name">
            {entry.isDir ? "📁 " : ""}
            {entry.name}
          </span>
        )}
        <span className="card-sub">
          {entry.isDir ? "フォルダ" : formatBytes(entry.size)}
          <span className="dot">·</span>
          {formatRelative(entry.mtime)}
          {entry.root ? (
            <span className="root-tag" title={entry.root}>
              {entry.root.split(/[\\/]/).filter(Boolean).pop()}
            </span>
          ) : null}
        </span>
        {tags?.length ? (
          <span className="card-tags">
            {tags.slice(0, 2).map((t) => (
              <span key={`${t.tag}-${t.source}`} className={`tag-chip tiny ${t.source === "ai" ? "ai" : ""}`}>
                {t.source === "ai" ? "✦" : ""}#{t.tag}
              </span>
            ))}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** Inline name editor for the list and details rows (the grid card has its own). */
function RowName({ entry, className }: { entry: FileEntry; className: string }) {
  const renameTarget = useStudio((s) => s.renameTarget);
  const [renaming, setRenaming] = useState(renameTarget === entry.path);
  const [draft, setDraft] = useState(entry.name);

  useEffect(() => {
    if (renameTarget === entry.path) {
      setRenaming(true);
      setDraft(entry.name);
    }
  }, [renameTarget, entry.path, entry.name]);

  const commit = () => {
    setRenaming(false);
    useStudio.getState().setRenameTarget(null);
    if (draft.trim() && draft !== entry.name) void useStudio.getState().renamePath(entry.path, draft.trim());
  };

  if (!renaming) return <span className={className}>{entry.name}</span>;
  return (
    <input
      className="rename-input"
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setRenaming(false);
          useStudio.getState().setRenameTarget(null);
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
}

/** Same props give the same card, so a scroll frame can skip it. */
const FileCardMemo = memo(FileCard);

function ContextMenu({
  entry,
  x,
  y,
  onClose,
}: {
  entry: FileEntry;
  x: number;
  y: number;
  onClose: () => void;
}) {
  const selection = useStudio((s) => s.selection);
  const ref = useRef<HTMLDivElement>(null);
  const store = useStudio.getState();
  const api = store.api;
  const targets = selection.includes(entry.path) ? selection : [entry.path];
  const single = targets.length === 1;
  const archives = targets.filter((p) => /\.(zip|7z|rar|tar|gz|tgz|bz2|xz|zst|lzh)$/i.test(p));
  const allApps = targets.length > 0 && targets.every((p) => /\.(exe|lnk)$/i.test(p));
  const pinned = useStudio((s) => (s.settings.pinnedPaths || []).includes(entry.path));

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);

  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <div ref={ref} className="context-menu" style={{ left: x, top: y }}>
      <button onClick={run(() => (entry.isDir ? void store.openFolder(entry.path) : void api?.openPath(entry.path)))}>
        <Icon name="external" size={14} /> 開く
      </button>
      {!entry.isDir ? (
        <button
          onClick={run(() => {
            store.select(entry.path);
            store.setRightTab("preview");
            void store.patchSettings({ previewOpen: true });
          })}
        >
          <Icon name="eye" size={14} /> プレビュー<span className="menu-key">Space</span>
        </button>
      ) : null}
      {(entry.kind === "video" || (entry.kind === "audio" && !/\.(mid|midi)$/i.test(entry.path))) && single && isDesktop ? (
        <button
          onClick={run(() => {
            const sameKind = store.listing.entries
              .filter((e) =>
                !e.isDir &&
                (entry.kind === "video"
                  ? e.kind === "video"
                  : e.kind === "audio" && !/\.(mid|midi)$/i.test(e.path)),
              )
              .map((e) => e.path);
            void api
              ?.openMiniPlayer(entry.path, entry.kind as "video" | "audio", sameKind)
              .catch((err) => store.toast((err as Error).message, "error"));
          })}
        >
          <Icon name="pip" size={14} /> ピクチャインピクチャで再生
        </button>
      ) : null}
      <button onClick={run(() => void api?.revealPath(entry.path))}>
        <Icon name="folder" size={14} /> エクスプローラーで表示
      </button>
      <button onClick={run(() => void store.createShortcuts(targets))}>
        <Icon name="link" size={14} /> ショートカットを作成
      </button>
      {single && /\.(exe|lnk|msc|bat|cmd)$/i.test(entry.path) ? (
        <button onClick={run(() => void store.runElevated(entry.path))}>
          <Icon name="shield" size={14} /> 管理者として実行
        </button>
      ) : null}
      {allApps ? (
        <button onClick={run(() => void store.addApps(targets))}>
          <Icon name="grid" size={14} /> アプリ一覧に追加
        </button>
      ) : null}
      {archives.length ? (
        <button onClick={run(() => void store.extractArchives(archives))}>
          <Icon name="archive" size={14} /> ここに展開
        </button>
      ) : null}
      <button onClick={run(() => void store.togglePin(entry.path))}>
        <Icon name="pin" size={14} /> {pinned ? "ピン留めを解除" : "ピン留め"}
      </button>
      <div className="menu-sep" />
      <button onClick={run(() => store.setRenameTarget(entry.path))} disabled={!single}>
        <Icon name="edit" size={14} /> 名前変更<span className="menu-key">F2</span>
      </button>
      <button onClick={run(() => store.copySelection(false))}>
        <Icon name="copy" size={14} /> コピー<span className="menu-key">Ctrl+C</span>
      </button>
      <button onClick={run(() => store.copySelection(true))}>
        <Icon name="cut" size={14} /> 切り取り<span className="menu-key">Ctrl+X</span>
      </button>
      <button
        onClick={run(() => {
          const dir = entry.isDir ? entry.path : entry.path.replace(/[\\/][^\\/]+$/, "");
          void store.paste(dir);
        })}
        disabled={!store.clipboard.paths.length}
      >
        <Icon name="paste" size={14} /> 貼り付け<span className="menu-key">Ctrl+V</span>
      </button>
      <div className="menu-sep" />
      <button onClick={run(() => void store.proposeOrganization())}>
        <Icon name="sparkles" size={14} /> AIで整理案を作る
      </button>
      <button onClick={run(() => void store.analyzeFiles(targets))}>
        <Icon name="scan" size={14} /> AIで解析<span className="menu-key">Ctrl+Shift+A</span>
      </button>
      <button onClick={run(() => {
        const tag = window.prompt("タグを入力（#は不要）");
        if (tag) void store.addTag(tag, targets);
      })}>
        <Icon name="tag" size={14} /> タグを付ける
      </button>
      <button onClick={run(() => void (api?.compressZip(targets).then((d) => { if (d) void api?.revealPath(d); }).catch(() => {})))}>
        <Icon name="archive" size={14} />　ZIPに圧縮
      </button>
      <div className="menu-sep" />
      <button className="danger" onClick={run(() => void store.deleteSelection())}>
        <Icon name="trash" size={14} /> ゴミ箱へ移動<span className="menu-key">Del</span>
      </button>
    </div>
  );
}

/** Right-click on the empty area: folder-level actions instead of nothing. */
function BlankMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const view = useStudio((s) => s.view);
  const clipboard = useStudio((s) => s.clipboard);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);

  const store = useStudio.getState();
  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <div ref={ref} className="context-menu" style={{ left: x, top: y }}>
      <button onClick={run(() => void store.createFolder())} disabled={!view.path}>
        <Icon name="plus" size={14} /> 新しいフォルダ
      </button>
      <button
        onClick={run(() => view.path && void store.paste(view.path))}
        disabled={!view.path || !clipboard.paths.length}
      >
        <Icon name="paste" size={14} /> 貼り付け<span className="menu-key">Ctrl+V</span>
      </button>
      <div className="menu-sep" />
      <button onClick={run(() => store.selectAll())} disabled={!useStudio.getState().listing.entries.length}>
        <Icon name="layers" size={14} /> すべて選択<span className="menu-key">Ctrl+A</span>
      </button>
      <button onClick={run(() => void store.reload())}>
        <Icon name="refresh" size={14} /> 再読み込み<span className="menu-key">F5</span>
      </button>
      <button onClick={run(() => void store.copyPath(view.path || ""))} disabled={!view.path}>
        <Icon name="copy" size={14} /> パスをコピー
      </button>
    </div>
  );
}

export function FileArea() {
  const listing = useStudio((s) => s.listing);
  const settings = useStudio((s) => s.settings);
  const clipboard = useStudio((s) => s.clipboard);
  const selection = useStudio((s) => s.selection);
  const view = useStudio((s) => s.view);
  const api = useStudio((s) => s.api);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 900, h: 600 });
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRaf = useRef(0);
  const scrollRow = useRef(0);
  const [menu, setMenu] = useState<{ entry: FileEntry; x: number; y: number } | null>(null);
  const [dropping, setDropping] = useState(false);
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [blankMenu, setBlankMenu] = useState<{ x: number; y: number } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const marqueeRef = useRef<{ x: number; y: number; base: string[]; additive: boolean } | null>(null);

  // Rubber-band selection: drag across empty canvas to select every tile the box touches.
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const start = marqueeRef.current;
      const canvas = canvasRef.current;
      if (!start || !canvas) return;
      ev.preventDefault();
      const cr = canvas.getBoundingClientRect();
      const x = Math.max(0, ev.clientX - cr.left);
      const y = Math.max(0, ev.clientY - cr.top);
      const left = Math.min(start.x, x);
      const top = Math.min(start.y, y);
      const width = Math.abs(x - start.x);
      const height = Math.abs(y - start.y);
      setMarquee({ left, top, width, height });
      const area = {
        left: cr.left + left,
        top: cr.top + top,
        right: cr.left + left + width,
        bottom: cr.top + top + height,
      };
      const hits: string[] = [];
      canvas.querySelectorAll<HTMLElement>("[data-path]").forEach((node) => {
        const r = node.getBoundingClientRect();
        if (r.bottom < area.top || r.top > area.bottom || r.right < area.left || r.left > area.right) return;
        const p = node.dataset.path;
        if (p) hits.push(p);
      });
      const next = start.additive ? [...new Set([...start.base, ...hits])] : hits;
      useStudio.setState({ selection: next, lastClicked: next.length ? next[next.length - 1] : null });
    };
    const onUp = () => {
      if (!marqueeRef.current) return;
      marqueeRef.current = null;
      setMarquee(null);
      setSelecting(false);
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

  const beginMarquee = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".card, .list-item, .details-item, .details-head")) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cr = canvas.getBoundingClientRect();
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    marqueeRef.current = {
      x: e.clientX - cr.left,
      y: e.clientY - cr.top,
      base: additive ? useStudio.getState().selection : [],
      additive,
    };
    if (!additive) useStudio.setState({ selection: [], lastClicked: null });
    setSelecting(true);
  };

  // Measure the scroll area whenever its DOM node changes. A plain [] effect missed
  // the node when it was recreated or still absent, leaving the grid on a stale width.
  const scrollObs = useRef<ResizeObserver | null>(null);
  const setScrollNode = useCallback((node: HTMLDivElement | null) => {
    scrollObs.current?.disconnect();
    scrollObs.current = null;
    scrollRef.current = node;
    if (!node) return;
    const ro = new ResizeObserver(() => setBox({ w: node.clientWidth, h: node.clientHeight }));
    ro.observe(node);
    scrollObs.current = ro;
    setBox({ w: node.clientWidth, h: node.clientHeight });
  }, []);
  useEffect(() => () => scrollObs.current?.disconnect(), []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    scrollRow.current = 0;
    setScrollTop(0);
  }, [view.path, view.id, view.label]);

  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);

  // One Set per selection change turns the per-card "includes" scan into a lookup.
  const selectedSet = useMemo(() => new Set(selection), [selection]);

  const mode = settings.viewMode;
  const gap = 14;
  const baseCell = settings.thumbSize;
  // Fit the row to the available width. Counting only whole `thumbSize` tiles left
  // wide empty margins (opening the preview/AI panel dropped the grid to 3 columns),
  // so take one more column when its tiles stay close to the chosen size.
  const avail = Math.max(1, box.w - 12);
  const fitCell = (n: number) => Math.floor((avail - gap * (n - 1)) / n);
  let cols = 1;
  let cell = baseCell;
  if (mode === "grid") {
    cols = Math.max(1, Math.floor((avail + gap) / (baseCell + gap)));
    const extra = fitCell(cols + 1);
    if (extra >= Math.ceil(baseCell * 0.85)) {
      cols += 1;
      cell = extra;
    } else {
      cell = Math.min(baseCell, fitCell(cols));
    }
  }
  const rowH = mode === "grid" ? cell + 64 : mode === "list" ? 44 : 30;

  const entries = listing.entries;
  const totalRows = Math.ceil(entries.length / cols);
  const startRow = Math.max(0, Math.floor(scrollTop / rowH) - 2);
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + box.h) / rowH) + 3);

  const openEntry = useCallback(
    (entry: FileEntry) => {
      const store = useStudio.getState();
      if (entry.isDir) {
        void store.openFolder(entry.path);
        return;
      }
      store.select(entry.path);
      if (entry.kind === "image" && store.api) {
        store.setLightbox(entry.path);
        return;
      }
      void store.api?.openPath(entry.path).catch((err) => store.toast((err as Error).message, "error"));
    },
    [],
  );

  const handleDropPaths = useCallback((paths: string[], dest: string) => {
    void useStudio.getState().movePaths(paths, dest, "move");
  }, []);

  const handleOsDrop = useCallback(async (destDir: string, files: FileList | File[]) => {
    if (!api) return;
    const arr = Array.from(files);
    const existingPaths: string[] = [];
    let savedAny = false;
    for (const f of arr) {
      const p = api.pathForFile(f);
      if (p) { existingPaths.push(p); continue; }
      try {
        const buf = await f.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const b64 = btoa(bin);
        await api.saveDropped(destDir, f.name || "dropped", b64);
        savedAny = true;
      } catch {
        /* ignore unreadable dropped file */
      }
    }
    if (existingPaths.length) void useStudio.getState().movePaths(existingPaths, destDir, "copy");
    if (savedAny) void useStudio.getState().reload();
  }, [api]);

  /** Drag payload and folder drop target for the list / details rows. */
  const rowDragProps = (entry: FileEntry) => {
    const drop = entry.isDir
      ? {
          onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
            if (!e.dataTransfer.types.includes("application/x-afs-paths") && !e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
            e.currentTarget.classList.add("drop");
          },
          onDragLeave: (e: React.DragEvent<HTMLDivElement>) => e.currentTarget.classList.remove("drop"),
          onDrop: (e: React.DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.classList.remove("drop");
            const raw = e.dataTransfer.getData("application/x-afs-paths");
            if (raw) {
              try {
                handleDropPaths(JSON.parse(raw) as string[], entry.path);
              } catch {
                /* ignore malformed drag payload */
              }
            } else if (e.dataTransfer.files.length && api) {
              const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
              if (paths.length) void useStudio.getState().movePaths(paths, entry.path, "copy");
              else {
                // Browser drag (no real path): read the file data and save it into the folder.
                void (async () => {
                  for (const f of Array.from(e.dataTransfer.files)) {
                    try {
                      const buf = await f.arrayBuffer();
                      const bytes = new Uint8Array(buf);
                      let bin = "";
                      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
                      await api.saveDropped(entry.path, f.name || "dropped", btoa(bin));
                    } catch { /* ignore */ }
                  }
                  void useStudio.getState().reload();
                })();
              }
            }
          },
        }
      : {};
    return {
      draggable: true,
      onDragStart: (e: React.DragEvent<HTMLDivElement>) => {
        const state = useStudio.getState();
        const paths = state.selection.includes(entry.path) ? state.selection : [entry.path];
        e.currentTarget.classList.add("dragging");
        markDragCursor(true);
        // Native Windows drag: other apps (Explorer, editors...) receive the real paths.
        if (api?.startDrag) {
          e.preventDefault();
          api.startDrag(paths);
          const node = e.currentTarget;
          window.setTimeout(() => {
            node.classList.remove("dragging");
            markDragCursor(false);
          }, 4000);
          return;
        }
        e.dataTransfer.setData("application/x-afs-paths", JSON.stringify(paths));
        e.dataTransfer.effectAllowed = "copyMove";
      },
      onDragEnd: (e: React.DragEvent<HTMLDivElement>) => {
        e.currentTarget.classList.remove("dragging");
        markDragCursor(false);
      },
      ...drop,
    };
  };

  const rows = useMemo(() => {
    const out: { index: number; items: FileEntry[] }[] = [];
    for (let r = startRow; r < endRow; r++) {
      out.push({ index: r, items: entries.slice(r * cols, r * cols + cols) });
    }
    return out;
  }, [startRow, endRow, cols, entries]);

  const openMenu = useCallback((entry: FileEntry, x: number, y: number) => setMenu({ entry, x, y }), []);

  // Scroll fires many times per frame. Do one update per frame, and skip the
  // re-render while the first visible row stays the same.
  const onScroll = () => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const el = scrollRef.current;
      if (!el) return;
      const top = el.scrollTop;
      if (top + el.clientHeight > totalRows * rowH - rowH * 4) void useStudio.getState().loadMore();
      const row = Math.floor(top / rowH);
      if (row === scrollRow.current) return;
      scrollRow.current = row;
      setScrollTop(top);
    });
  };

  const canDropOsFiles = Boolean(api && view.path);

  if (listing.error) {
    return (
      <div className="file-error">
        <Icon name="warning" size={28} />
        <h3>このフォルダを表示できません</h3>
        <p>{listing.error}</p>
        <div className="row gap">
          <button className="btn" onClick={() => void useStudio.getState().reload()}>再試行</button>
          <button className="btn ghost" onClick={() => void useStudio.getState().up()}>親フォルダへ</button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`file-area ${dropping ? "os-drop" : ""} ${selecting ? "selecting" : ""}`}
      onDragOver={(e) => {
        if (!canDropOsFiles) return;
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        setDropping(false);
        if (!canDropOsFiles || !api || !view.path) return;
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void handleOsDrop(view.path, e.dataTransfer.files);
      }}
    >
      {mode === "details" ? (
        <div className="details-head" style={{ maxWidth: settings.listRowWidth || undefined }}>
          {(
            [
              ["name", "名前"],
              ["kind", "種類"],
              ["size", "サイズ"],
              ["date", "更新日時"],
            ] as const
          ).map(([key, label]) => (
            <button key={key} title={`${label}で並び替え`} onClick={() => void useStudio.getState().sortBy(key)}>
              {label}
              {settings.sort === key ? (
                <span className="sort-mark" aria-label={settings.order === "asc" ? "昇順" : "降順"}>
                  {settings.order === "asc" ? " ▲" : " ▼"}
                </span>
              ) : null}
            </button>
          ))}
          <span>パス</span>
        </div>
      ) : null}

      <div
        className="file-scroll"
        ref={setScrollNode}
        onScroll={onScroll}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest("[data-path]")) return;
          e.preventDefault();
          useStudio.getState().clearSelection();
          setBlankMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div
          className="file-canvas"
          ref={canvasRef}
          onPointerDown={beginMarquee}
          style={{ height: Math.max(totalRows * rowH, box.h - 10) }}
        >
          {marquee ? (
            <div
              className="marquee-box"
              style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }}
            />
          ) : null}
          {rows.map((row) =>
            mode === "grid" ? (
              <div
                key={row.index}
                className="file-row grid"
                style={{
                  top: row.index * rowH,
                  height: rowH,
                  // Fixed columns: a 1fr grid stretched each tile wider than the
                  // thumbnail height, so the previews looked like wide strips.
                  gridTemplateColumns: `repeat(${cols}, ${cell}px)`,
                  justifyContent: "center",
                  gap: `${gap}px`,
                }}
              >
                {row.items.map((entry) => (
                  <FileCardMemo
                    key={entry.path}
                    entry={entry}
                    selected={selectedSet.has(entry.path)}
                    focused={false}
                    thumbSize={cell}
                    onOpen={openEntry}
                    onMenu={openMenu}
                    onDropPaths={handleDropPaths}
                  />
                ))}
              </div>
            ) : mode === "list" ? (
              <div key={row.index} className="file-row list" style={{ top: row.index * rowH, height: rowH, maxWidth: settings.listRowWidth || undefined }}>
                {row.items.map((entry) => (
                  <div
                    key={entry.path}
                    className={`list-item ${selectedSet.has(entry.path) ? "selected" : ""} ${clipboard.cut && clipboard.paths.includes(entry.path) ? "cut" : ""}`}
                    {...rowDragProps(entry)}
                    data-path={entry.path}
                    onClick={(e) => useStudio.getState().select(entry.path, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })}
                    onDoubleClick={() => openEntry(entry)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const st = useStudio.getState();
                      if (!st.selection.includes(entry.path)) st.select(entry.path);
                      setMenu({ entry, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <span className="list-glyph" style={{ color: KIND_COLOR[entry.kind] }}>
                      {entry.isDir ? "📁" : KIND_GLYPH[entry.kind] || "📦"}
                    </span>
                    <RowName entry={entry} className="list-name" />
                    <span className="list-kind">{kindLabel(entry.kind)}</span>
                    <span className="list-size">{entry.isDir ? "—" : formatBytes(entry.size)}</span>
                    <span className="list-date">{formatDate(entry.mtime)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div key={row.index} className="file-row details" style={{ top: row.index * rowH, height: rowH, maxWidth: settings.listRowWidth || undefined }}>
                {row.items.map((entry) => (
                  <div
                    key={entry.path}
                    className={`details-item ${selectedSet.has(entry.path) ? "selected" : ""} ${clipboard.cut && clipboard.paths.includes(entry.path) ? "cut" : ""}`}
                    {...rowDragProps(entry)}
                    data-path={entry.path}
                    onClick={(e) => useStudio.getState().select(entry.path, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })}
                    onDoubleClick={() => openEntry(entry)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const st = useStudio.getState();
                      if (!st.selection.includes(entry.path)) st.select(entry.path);
                      setMenu({ entry, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <span className="details-name">
                      <span className="list-glyph" style={{ color: KIND_COLOR[entry.kind] }}>
                        {entry.isDir ? "📁" : KIND_GLYPH[entry.kind] || "📦"}
                      </span>
                      <RowName entry={entry} className="details-name-text" />
                    </span>
                    <span>{kindLabel(entry.kind)}</span>
                    <span className="num">{entry.isDir ? "—" : formatBytes(entry.size)}</span>
                    <span>{formatDate(entry.mtime)}</span>
                    <span className="details-path">{entry.path}</span>
                  </div>
                ))}
              </div>
            ),
          )}
        </div>

        {!entries.length && !listing.loading ? (
          <div className="empty-state">
            <div className="empty-icon">{view.kind === "workspace" ? "⭐" : "📂"}</div>
            <h3>
              {view.kind === "duplicates"
                ? "重複ファイルはありません"
                : view.kind === "workspace"
                  ? "このワークスペースは空です"
                  : view.query
                    ? "条件に一致するファイルがありません"
                    : "このフォルダは空です"}
            </h3>
            <p>
              {view.kind === "duplicates"
                ? "同じ内容のファイルは見つかりませんでした。"
                : view.kind === "workspace"
                ? "ワークスペースにフォルダを追加すると、複数の場所を横断して表示できます。"
                : view.query
                  ? "検索条件を変えるか、インデックスを作成してください（サイドバー → インデックス作成）。"
                  : "ファイルをドラッグ＆ドロップするか、右クリックから新規フォルダを作成できます。"}
            </p>
            {view.kind === "folder" ? (
              <button className="btn" onClick={() => void useStudio.getState().createFolder()}>
                <Icon name="plus" size={14} /> 新規フォルダ
              </button>
            ) : null}
          </div>
        ) : null}

        {listing.loading ? (
          <div className="loading-bar">
            <span className="spinner" /> 読み込み中…
          </div>
        ) : null}
        {dropping ? <div className="drop-overlay">ここにドロップしてコピー</div> : null}
      </div>

      {menu ? <ContextMenu entry={menu.entry} x={menu.x} y={menu.y} onClose={() => setMenu(null)} /> : null}
      {blankMenu ? <BlankMenu x={blankMenu.x} y={blankMenu.y} onClose={() => setBlankMenu(null)} /> : null}
    </div>
  );
}
