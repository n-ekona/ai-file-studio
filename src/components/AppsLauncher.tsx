import { useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "../store/useStudio";
import { Icon } from "./icons";
import type { AppEntry, AppFolder } from "../lib/types";

/** Icons come from the OS and never change, so one lookup per path is enough.
 *  The map is bounded so a long session with thousands of apps cannot pile up
 *  decoded icon data URLs. */
const iconCache = new Map<string, string | null>();
const ICON_CACHE_MAX = 300;
function cacheIcon(path: string, url: string | null) {
  iconCache.set(path, url);
  while (iconCache.size > ICON_CACHE_MAX) {
    const oldest = iconCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    iconCache.delete(oldest);
  }
}
const PAGE = 240;

function useAppIcon(entry: AppEntry) {
  const api = useStudio((s) => s.api);
  const [url, setUrl] = useState<string | null>(() => iconCache.get(entry.path) ?? null);

  useEffect(() => {
    if (!api || iconCache.has(entry.path)) {
      setUrl(iconCache.get(entry.path) ?? null);
      return;
    }
    iconCache.set(entry.path, null);
    let alive = true;
    void api
      .appIcon(entry.path)
      .then((u) => {
        cacheIcon(entry.path, u);
        if (alive) setUrl(u);
      })
      .catch(() => {
        /* no icon: the card shows a plain glyph */
      });
    return () => {
      alive = false;
    };
  }, [api, entry.path]);

  return url;
}

async function askRemoveApp(entry: AppEntry) {
  const ok = await useStudio.getState().askConfirm({
    title: `「${entry.name}」を一覧から削除しますか？`,
    note: "一覧から消えるだけです。アプリ本体は削除されません。",
    confirmLabel: "一覧から削除",
  });
  if (ok) void useStudio.getState().removeApp(entry.path);
}

function AppCard({
  entry,
  folders,
  currentFolderId,
  menuOpen,
  selected,
  selectedOnly,
  onToggle,
  onSelectOnly,
  onMenu,
}: {
  entry: AppEntry;
  folders: AppFolder[];
  currentFolderId: string | null;
  menuOpen: boolean;
  selected: boolean;
  selectedOnly: boolean;
  onToggle: (path: string) => void;
  onSelectOnly: (path: string) => void;
  onMenu: (open: boolean) => void;
}) {
  const api = useStudio((s) => s.api);
  const icon = useAppIcon(entry);
  const move = (folderId: string | null) => {
    onMenu(false);
    void useStudio.getState().moveAppToFolder(entry.path, folderId);
  };

  return (
    <div className={`app-card-wrap ${selected ? "selected" : ""}`}>
      <button
        className="app-card"
        data-app-path={entry.path}
        title={`${entry.path}\nクリックで選択 · もう一度クリックで起動 · Ctrl+クリックで複数選択`}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) {
            onToggle(entry.path);
            return;
          }
          if (selectedOnly) {
            void useStudio.getState().launchApp(entry.path);
            return;
          }
          onSelectOnly(entry.path);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          void api?.revealPath(entry.path);
        }}
      >
        <span className="app-icon">
          {icon ? <img src={icon} alt="" draggable={false} /> : <Icon name="file" size={22} />}
        </span>
        <span className="app-name">{entry.name}</span>
        <span className="app-dir">{entry.dir}</span>
      </button>
      <span className="app-actions">
        <button className="app-remove" title="管理者として実行" onClick={() => void useStudio.getState().runElevated(entry.path)}>
          <Icon name="shield" size={11} />
        </button>
        <button className="app-remove" title="フォルダへ移動 / 一覧から削除" onClick={() => onMenu(!menuOpen)}>
          <Icon name="folder" size={11} />
        </button>
        <button className="app-remove" title="一覧から削除" onClick={() => void askRemoveApp(entry)}>
          <Icon name="x" size={11} />
        </button>
      </span>
      {menuOpen ? (
        <div className="app-menu">
          <div className="app-menu-title">フォルダへ移動</div>
          {folders.length ? (
            folders.map((f) => (
              <button key={f.id} onClick={() => move(f.id)}>
                <Icon name="folder" size={11} /> {f.name}
              </button>
            ))
          ) : (
            <span className="app-menu-note">フォルダがありません</span>
          )}
          {currentFolderId ? <button onClick={() => move(null)}>フォルダから出す</button> : null}
          <button className="danger" onClick={() => void askRemoveApp(entry)}>
            一覧から削除
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** One folder tile in the app list. The name can be changed in place. */
function FolderTile({
  folder,
  count,
  renaming,
  onOpen,
  onRename,
  onDelete,
}: {
  folder: AppFolder;
  count: number;
  renaming: boolean;
  onOpen: () => void;
  onRename: (name: string | null) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(folder.name);

  return (
    <div className="app-folder">
      {renaming ? (
        <div className="app-folder-edit">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onRename(name);
              if (e.key === "Escape") onRename(null);
            }}
          />
          <button className="btn ghost small" onClick={() => onRename(name)}>
            保存
          </button>
        </div>
      ) : (
        <>
          <button className="app-folder-main" onClick={onOpen} title={folder.name}>
            <Icon name="folder" size={26} />
            <span className="app-name">{folder.name}</span>
            <span className="app-dir">{count} 件</span>
          </button>
          <span className="app-actions">
            <button className="app-remove" title="名前を変更" onClick={() => onRename(folder.name)}>
              ✎
            </button>
            <button
              className="app-remove"
              title="フォルダを削除（中身は一覧へ戻ります）"
              onClick={async () => {
                const ok = await useStudio.getState().askConfirm({
                  title: `フォルダ「${folder.name}」を削除しますか？`,
                  note: "中のアプリは一覧に戻ります。",
                  confirmLabel: "削除",
                });
                if (ok) onDelete();
              }}
            >
              <Icon name="x" size={11} />
            </button>
          </span>
        </>
      )}
    </div>
  );
}

export function AppsLauncher() {
  const apps = useStudio((s) => s.apps);
  const folders = useStudio((s) => s.appFolders);
  const loading = useStudio((s) => s.appsLoading);
  const sort = useStudio((s) => s.appsSort);
  const order = useStudio((s) => s.appsOrder);
  const scannedAt = useStudio((s) => s.appsScannedAt);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; base: Set<string>; additive: boolean } | null>(null);

  useEffect(() => {
    void useStudio.getState().loadApps(false);
  }, []);

  // Drag a box across the grid to select many apps at once (like the file grid).
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const start = dragRef.current;
      if (!start) return;
      ev.preventDefault();
      const x = ev.clientX;
      const y = ev.clientY;
      const left = Math.min(start.x, x);
      const top = Math.min(start.y, y);
      const width = Math.abs(x - start.x);
      const height = Math.abs(y - start.y);
      setMarquee({ left, top, width, height });
      const hits = new Set<string>();
      document.querySelectorAll<HTMLElement>(".apps-grid [data-app-path]").forEach((node) => {
        const r = node.getBoundingClientRect();
        if (r.bottom < top || r.top > top + height || r.right < left || r.left > left + width) return;
        const p = node.dataset.appPath;
        if (p) hits.add(p);
      });
      setSelected(start.additive ? new Set([...start.base, ...hits]) : hits);
    };
    const onUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setMarquee(null);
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

  const openFolder = folders.find((f) => f.id === openFolderId) || null;

  // An app that sits in a folder shows only inside that folder.
  const inFolders = useMemo(() => {
    const set = new Set<string>();
    for (const f of folders) for (const p of f.paths) set.add(p.toLowerCase());
    return set;
  }, [folders]);

  const scope = useMemo(() => {
    if (!openFolder) return apps.filter((a) => !inFolders.has(a.path.toLowerCase()));
    const wanted = new Set(openFolder.paths.map((p) => p.toLowerCase()));
    return apps.filter((a) => wanted.has(a.path.toLowerCase()));
  }, [apps, inFolders, openFolder]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? scope.filter((a) => a.name.toLowerCase().includes(q) || a.dir.toLowerCase().includes(q))
      : scope.slice();
    const dir = order === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sort === "date") return (a.mtime - b.mtime) * dir || a.name.localeCompare(b.name, "ja");
      if (sort === "dir") return a.dir.localeCompare(b.dir, "ja") * dir || a.name.localeCompare(b.name, "ja");
      return a.name.localeCompare(b.name, "ja") * dir;
    });
    return list;
  }, [scope, query, sort, order]);

  useEffect(() => setLimit(PAGE), [query, sort, order, openFolderId]);
  useEffect(() => setMenuFor(null), [openFolderId, query]);
  // Selection only holds apps that are still visible (query/folder/delete changes).
  useEffect(() => {
    const visible = new Set(rows.map((a) => a.path));
    setSelected((prev) => {
      const next = new Set([...prev].filter((p) => visible.has(p)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  const toggleSelected = (path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const selectOnly = (path: string) => setSelected(new Set([path]));

  const launchSelected = async () => {
    const targets = rows.filter((a) => selected.has(a.path));
    for (const a of targets) await useStudio.getState().launchApp(a.path);
  };

  const removeSelected = async () => {
    const targets = rows.filter((a) => selected.has(a.path));
    if (!targets.length) return;
    const ok = await useStudio.getState().askConfirm({
      title: `${targets.length}件のアプリを一覧から削除しますか？`,
      note: "一覧から消えるだけです。アプリ本体は削除されません。",
      confirmLabel: "一覧から削除",
    });
    if (!ok) return;
    await useStudio.getState().removeApps(targets.map((a) => a.path));
    setSelected(new Set());
  };

  const beginMarquee = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".app-card, .app-folder, .apps-bar, button, input")) return;
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    dragRef.current = {
      x: e.clientX,
      y: e.clientY,
      base: additive ? new Set(selected) : new Set(),
      additive,
    };
    if (!additive) setSelected(new Set());
  };

  const shown = rows.slice(0, limit);
  const sortButtons: { key: "name" | "date" | "dir"; label: string }[] = [
    { key: "name", label: "名前" },
    { key: "date", label: "更新日" },
    { key: "dir", label: "場所" },
  ];

  return (
    <div
      className={`apps-view ${marquee ? "selecting" : ""}`}
      onPointerDown={beginMarquee}
      onClick={() => (menuFor ? setMenuFor(null) : undefined)}
    >
      <div className="apps-bar">
        {openFolder ? (
          <button className="btn ghost small" onClick={() => setOpenFolderId(null)}>
            ← 戻る
          </button>
        ) : null}
        <div className="apps-search">
          <Icon name="search" size={13} />
          <input
            placeholder={openFolder ? `「${openFolder.name}」内を絞り込み` : "アプリ名で絞り込み"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="apps-sort">
          {sortButtons.map((b) => (
            <button
              key={b.key}
              className={sort === b.key ? "active" : ""}
              onClick={() => useStudio.getState().setAppsSort(b.key)}
            >
              {b.label}
              {sort === b.key ? <Icon name={order === "asc" ? "down" : "up"} size={11} /> : null}
            </button>
          ))}
        </div>
        <button
          className="btn ghost small"
          disabled={loading}
          onClick={async () => {
            const picked = await useStudio.getState().api?.pickFolder("アプリの入ったフォルダを選択", true);
            if (!picked || !picked.length) return;
            await useStudio.getState().addAppsFromFolders(picked);
          }}
        >
          フォルダから追加
        </button>
        <button className="btn ghost small" disabled={loading} onClick={() => void useStudio.getState().loadApps(true)}>
          {loading ? "スキャン中…" : "再スキャン"}
        </button>
        <button className="btn ghost small" onClick={() => setNewFolder("")}>
          ＋ フォルダ
        </button>
        <span className="apps-count">
          {rows.length} 件
          <span className="muted"> · クリックで選択、もう一度クリックで起動</span>
          {scannedAt ? <span className="muted"> · {new Date(scannedAt).toLocaleString("ja-JP")}</span> : null}
        </span>
      </div>

      {selected.size > 0 ? (
        <div className="apps-selected-bar">
          <span className="apps-selected-count">{selected.size}件を選択中</span>
          <button className="btn primary small" onClick={() => void launchSelected()}>
            <Icon name="play" size={12} /> まとめて起動
          </button>
          <button className="btn ghost small" onClick={() => void removeSelected()}>
            <Icon name="trash" size={12} /> 一覧から削除
          </button>
          <button className="btn ghost small" onClick={() => setSelected(new Set())}>
            選択解除
          </button>
        </div>
      ) : null}

      {openFolder ? (
        <div className="apps-folder-head">
          <Icon name="folder" size={14} />
          <span>{openFolder.name}</span>
        </div>
      ) : (
        <div className="apps-folders">
          {folders.map((f) => (
            <FolderTile
              key={f.id}
              folder={f}
              count={f.paths.length}
              renaming={renaming === f.id}
              onOpen={() => setOpenFolderId(f.id)}
              onRename={(name) => {
                if (name && name.trim()) void useStudio.getState().renameAppFolder(f.id, name.trim());
                setRenaming(null);
              }}
              onDelete={() => void useStudio.getState().deleteAppFolder(f.id)}
            />
          ))}
          {newFolder !== null ? (
            <div className="app-folder">
              <div className="app-folder-edit">
                <input
                  autoFocus
                  placeholder="フォルダ名"
                  value={newFolder}
                  onChange={(e) => setNewFolder(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const name = newFolder.trim();
                      if (name) void useStudio.getState().createAppFolder(name);
                      setNewFolder(null);
                    }
                    if (e.key === "Escape") setNewFolder(null);
                  }}
                />
                <button
                  className="btn ghost small"
                  onClick={() => {
                    const name = newFolder.trim();
                    if (name) void useStudio.getState().createAppFolder(name);
                    setNewFolder(null);
                  }}
                >
                  作成
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {loading && !rows.length ? (
        <div className="apps-empty">
          <span className="spinner" /> アプリを探しています…
        </div>
      ) : null}

      {!loading && !rows.length ? (
        <div className="apps-empty">
          <Icon name="grid" size={26} />
          <h3>{query ? "一致するアプリがありません" : "アプリがありません"}</h3>
          <p className="muted">「フォルダから追加」でアプリの入ったフォルダを選んでください。</p>
        </div>
      ) : null}

      <div className="apps-grid">
        {shown.map((a) => (
          <AppCard
            key={a.path}
            entry={a}
            folders={folders}
            currentFolderId={openFolderId}
            menuOpen={menuFor === a.path}
            selected={selected.has(a.path)}
            selectedOnly={selected.size === 1 && selected.has(a.path)}
            onToggle={toggleSelected}
            onSelectOnly={selectOnly}
            onMenu={(open) => setMenuFor(open ? a.path : null)}
          />
        ))}
      </div>

      {rows.length > shown.length ? (
        <div className="apps-more">
          <button className="btn ghost small" onClick={() => setLimit((n) => n + PAGE)}>
            さらに表示（残り {rows.length - shown.length} 件）
          </button>
        </div>
      ) : null}

      {marquee ? (
        <div
          className="apps-marquee"
          style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }}
        />
      ) : null}
    </div>
  );
}
