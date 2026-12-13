import { useEffect, useMemo, useState } from "react";
import { useStudio } from "../store/useStudio";
import { Icon } from "./icons";
import type { AppEntry } from "../lib/types";

/** Icons come from the OS and never change, so one lookup per path is enough. */
const iconCache = new Map<string, string | null>();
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
        iconCache.set(entry.path, u);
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

function AppCard({ entry }: { entry: AppEntry }) {
  const api = useStudio((s) => s.api);
  const icon = useAppIcon(entry);
  return (
    <div className="app-card-wrap">
      <button
        className="app-card"
        title={`${entry.path}
右クリックで場所を開く`}
        onClick={() => void useStudio.getState().launchApp(entry.path)}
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
        {entry.manual ? <span className="app-manual">手動</span> : null}
      </button>
      {entry.manual ? (
        <button
          className="app-remove"
          title="一覧から削除"
          onClick={(e) => {
            e.stopPropagation();
            void useStudio.getState().removeApp(entry.path);
          }}
        >
          <Icon name="x" size={11} />
        </button>
      ) : null}
    </div>
  );
}

export function AppsLauncher() {
  const apps = useStudio((s) => s.apps);
  const loading = useStudio((s) => s.appsLoading);
  const sort = useStudio((s) => s.appsSort);
  const order = useStudio((s) => s.appsOrder);
  const scannedAt = useStudio((s) => s.appsScannedAt);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    if (!apps.length) void useStudio.getState().loadApps();
  }, [apps.length]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? apps.filter((a) => a.name.toLowerCase().includes(q) || a.dir.toLowerCase().includes(q))
      : apps.slice();
    const dir = order === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sort === "date") return (a.mtime - b.mtime) * dir || a.name.localeCompare(b.name, "ja");
      if (sort === "dir") return a.dir.localeCompare(b.dir, "ja") * dir || a.name.localeCompare(b.name, "ja");
      return a.name.localeCompare(b.name, "ja") * dir;
    });
    return list;
  }, [apps, query, sort, order]);

  useEffect(() => setLimit(PAGE), [query, sort, order]);

  const shown = rows.slice(0, limit);
  const sortButtons: { key: "name" | "date" | "dir"; label: string }[] = [
    { key: "name", label: "名前" },
    { key: "date", label: "更新日" },
    { key: "dir", label: "場所" },
  ];

  return (
    <div className="apps-view">
      <div className="apps-bar">
        <div className="apps-search">
          <Icon name="search" size={13} />
          <input placeholder="アプリ名で絞り込み" value={query} onChange={(e) => setQuery(e.target.value)} />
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
          onClick={async () => {
            const paths = await useStudio.getState().api?.pickFiles();
            if (!paths || !paths.length) return;
            for (const pp of paths) await useStudio.getState().addApp(pp);
          }}
        >
          手動で追加
        </button>
        <button className="btn ghost small" disabled={loading} onClick={() => void useStudio.getState().loadApps(true)}>
          {loading ? "スキャン中…" : "再スキャン"}
        </button>
        <span className="apps-count">
          {rows.length} 件
          {scannedAt ? <span className="muted"> · {new Date(scannedAt).toLocaleString("ja-JP")}</span> : null}
        </span>
      </div>

      {loading && !rows.length ? (
        <div className="apps-empty">
          <span className="spinner" /> アプリを探しています…
        </div>
      ) : null}

      {!loading && !rows.length ? (
        <div className="apps-empty">
          <Icon name="grid" size={26} />
          <h3>{query ? "一致するアプリがありません" : "アプリが見つかりませんでした"}</h3>
          <p className="muted">
            {query
              ? "名前を変えるか、絞り込みを消してください。"
              : "Program Files とスタートメニューを探しました。「再スキャン」でやり直せます。"}
          </p>
        </div>
      ) : null}

      <div className="apps-grid">
        {shown.map((a) => (
          <AppCard key={a.path} entry={a} />
        ))}
      </div>

      {rows.length > shown.length ? (
        <div className="apps-more">
          <button className="btn ghost small" onClick={() => setLimit((n) => n + PAGE)}>
            さらに表示（残り {rows.length - shown.length} 件）
          </button>
        </div>
      ) : null}
    </div>
  );
}
