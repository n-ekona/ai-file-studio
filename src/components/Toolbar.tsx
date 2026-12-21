import { useEffect, useRef, useState } from "react";
import { useStudio } from "../store/useStudio";
import { Icon } from "./icons";
import { isDesktop } from "../lib/bridge";

/** Same choices as Explorer's sort list, both directions for each field. */
const SORT_OPTIONS = [
  { sort: "name", order: "asc", label: "名前順（昇順）" },
  { sort: "name", order: "desc", label: "名前順（降順）" },
  { sort: "date", order: "desc", label: "新しい順" },
  { sort: "date", order: "asc", label: "古い順" },
  { sort: "size", order: "desc", label: "サイズが大きい順" },
  { sort: "size", order: "asc", label: "サイズが小さい順" },
  { sort: "kind", order: "asc", label: "種類順（昇順）" },
  { sort: "kind", order: "desc", label: "種類順（降順）" },
] as const;

function sortButtonLabel(sort: string, order: "asc" | "desc"): string {
  if (sort === "date") return order === "desc" ? "新しい順" : "古い順";
  const field = sort === "size" ? "サイズ" : sort === "kind" ? "種類" : "名前";
  return `${field} ${order === "asc" ? "↑" : "↓"}`;
}

export function Toolbar() {
  const view = useStudio((s) => s.view);
  const historyIndex = useStudio((s) => s.historyIndex);
  const historyLength = useStudio((s) => s.history.length);
  const settings = useStudio((s) => s.settings);
  const providers = useStudio((s) => s.providers);
  const rightTab = useStudio((s) => s.rightTab);
  const [query, setQuery] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [pathEditing, setPathEditing] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!sortOpen) return;
    const close = (e: MouseEvent) => {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) setSortOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setSortOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [sortOpen]);

  const startPathEdit = () => {
    const current = useStudio.getState().view.path;
    if (!current) return;
    setPathDraft(current);
    setPathEditing(true);
  };

  const commitPath = () => {
    const value = pathDraft.trim().replace(/^"(.*)"$/, "$1");
    setPathEditing(false);
    if (!value) return;
    if (value.toLowerCase() === (useStudio.getState().view.path || "").toLowerCase()) return;
    void useStudio.getState().openFolder(value);
  };

  useEffect(() => {
    const onFocusSearch = () => inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        startPathEdit();
      }
    };
    window.addEventListener("studio:focus-search", onFocusSearch);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("studio:focus-search", onFocusSearch);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const submit = async (ai = false) => {
    const text = query.trim();
    if (!text) return;
    const store = useStudio.getState();
    if (ai && providers.length) {
      setSearchBusy(true);
      try {
        const api = store.api!;
        const res = await api.nlSearch({ query: text, roots: view.roots || store.settings.allowedRoots });
        await store.openPaths(res.results.map((r) => r.path), `✨ ${res.interpretation}`);
        store.toast(`AI検索: ${res.interpretation}（${res.count}件）`, "success");
      } catch (err) {
        store.toast((err as Error).message, "error");
      } finally {
        setSearchBusy(false);
      }
      return;
    }
    await store.openQuery({ text, orderBy: "mtime" }, `🔎 ${text}`);
  };

  const segments = (() => {
    if (view.kind === "folder" && view.path) {
      const parts = view.path.split(/(?<=\\)/).filter(Boolean);
      let acc = "";
      return parts.map((p) => {
        acc += p;
        const full = acc.replace(/\\$/, "") || p;
        return { label: p.replace(/\\$/, "") || p, path: full };
      });
    }
    if (view.kind === "workspace") {
      const ws = useStudio.getState().workspaces.find((w) => w.id === view.id);
      return [{ label: view.label, path: "" }, ...(ws?.roots || []).map((r) => ({ label: r, path: r }))];
    }
    return [{ label: view.label, path: "" }];
  })();

  return (
    <header className="toolbar">
      <div className="toolbar-nav">
        <button className="icon-btn" title="戻る (Alt+←)" disabled={historyIndex <= 0} onClick={() => useStudio.getState().back()}>
          <Icon name="back" />
        </button>
        <button
          className="icon-btn"
          title="進む (Alt+→)"
          disabled={historyIndex >= historyLength - 1}
          onClick={() => useStudio.getState().forward()}
        >
          <Icon name="forward" />
        </button>
        <button className="icon-btn" title="親フォルダへ (Alt+↑)" onClick={() => useStudio.getState().up()}>
          <Icon name="up" />
        </button>
        <button className="icon-btn" title="再読み込み (F5)" onClick={() => useStudio.getState().reload()}>
          <Icon name="refresh" />
        </button>
      </div>

      {pathEditing ? (
        <div className="breadcrumbs editing">
          <Icon name="folder" size={13} />
          <input
            className="path-input"
            autoFocus
            value={pathDraft}
            placeholder="フォルダのパスを入力"
            onChange={(e) => setPathDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitPath();
              if (e.key === "Escape") setPathEditing(false);
            }}
            onBlur={() => setPathEditing(false)}
          />
        </div>
      ) : (
      <div className="breadcrumbs" title={view.path || view.label} onDoubleClick={startPathEdit}>
        {segments.map((seg, i) => (
          <span key={`${seg.path}-${i}`} className="crumb-wrap">
            {i > 0 && <span className="crumb-sep">›</span>}
            <button
              className={`crumb ${i === segments.length - 1 ? "active" : ""}`}
              onClick={() => {
                if (seg.path && view.kind !== "workspace") useStudio.getState().openFolder(seg.path);
              }}
            >
              {seg.label}
            </button>
          </span>
        ))}
        {view.roots?.length ? <span className="pill subtle">{view.roots.length} フォルダ横断</span> : null}
        <button
          className="icon-btn tiny crumb-copy"
          title="パスをコピー"
          aria-label="パスをコピー"
          disabled={!view.path && !view.roots?.length}
          onClick={() => void useStudio.getState().copyPath(view.path || view.roots?.[0] || "")}
        >
          <Icon name="copy" size={13} />
        </button>
        <button
          className="icon-btn tiny crumb-copy"
          title="パスを直接入力 (Ctrl+L)"
          aria-label="パスを直接入力"
          disabled={!view.path}
          onClick={startPathEdit}
        >
          <Icon name="edit" size={13} />
        </button>
      </div>
      )}

      <div className="toolbar-search">
        <Icon name="search" size={15} />
        <input
          ref={inputRef}
          value={query}
          placeholder="ファイル名・パス・タグ検索  (Ctrl+F)"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit(e.shiftKey);
            if (e.key === "Escape") {
              setQuery("");
              e.currentTarget.blur();
            }
          }}
          disabled={searchBusy}
        />
        <button
          className={`icon-btn sparkle ${providers.length ? "" : "disabled"}`}
          title={providers.length ? "自然言語で検索（Shift+Enter）" : "AI検索にはプロバイダー設定が必要です"}
          onClick={() => void submit(true)}
        >
          <Icon name="sparkles" size={15} />
        </button>
      </div>

      <div className="toolbar-actions">
        {view.kind !== "apps" && !view.query ? (
          <div className="sort-wrap" ref={sortRef}>
            <button
              className={`btn ghost sort-btn ${sortOpen ? "active" : ""}`}
              title="並び替え"
              onClick={() => setSortOpen((v) => !v)}
            >
              <Icon name="sort" size={14} /> {sortButtonLabel(settings.sort, settings.order)}
            </button>
            {sortOpen ? (
              <div className="sort-menu" role="menu">
                {SORT_OPTIONS.map((o) => {
                  const active = settings.sort === o.sort && settings.order === o.order;
                  return (
                    <button
                      key={`${o.sort}-${o.order}`}
                      role="menuitemradio"
                      aria-checked={active}
                      className={active ? "active" : ""}
                      onClick={() => {
                        setSortOpen(false);
                        void useStudio.getState().setSort(o.sort, o.order);
                      }}
                    >
                      <span>{o.label}</span>
                      {active ? <Icon name="check" size={13} /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="segmented" role="group" aria-label="表示モード">
          {(
            [
              ["grid", "grid", "サムネイル"],
              ["list", "list", "リスト"],
              ["details", "details", "詳細"],
            ] as const
          ).map(([mode, icon, label]) => (
            <button
              key={mode}
              className={`icon-btn ${settings.viewMode === mode ? "active" : ""}`}
              title={label}
              onClick={() => void useStudio.getState().patchSettings({ viewMode: mode })}
            >
              <Icon name={icon} size={15} />
            </button>
          ))}
        </div>
        <button
          className="icon-btn"
          title="テーマ切り替え"
          onClick={() => void useStudio.getState().toggleTheme()}
        >
          <Icon name={settings.theme === "dark" ? "sun" : "moon"} size={16} />
        </button>
        <button
          className={`icon-btn ${settings.theme === "glass" ? "active" : ""}`}
          title="リキッドグラスのオン/オフ"
          onClick={() => void useStudio.getState().toggleGlass()}
        >
          <Icon name="layers" size={16} />
        </button>
        <button
          className={`btn ghost ${rightTab === "chat" ? "active" : ""}`}
          title="AIチャット (Ctrl+Shift+J)"
          onClick={() => {
            useStudio.getState().setRightTab("chat");
            void useStudio.getState().patchSettings({ previewOpen: true });
          }}
        >
          <Icon name="sparkles" size={15} /> AI
        </button>
        <button className="icon-btn" title="AI操作履歴" onClick={() => useStudio.getState().setModal("ops")}>
          <Icon name="undo" size={16} />
        </button>
        <button className="icon-btn" title="設定" onClick={() => useStudio.getState().setModal("settings")}>
          <Icon name="settings" size={16} />
        </button>
      </div>
      {!isDesktop ? <span className="demo-badge" title="ブラウザではデモデータを表示します">DEMO</span> : null}
    </header>
  );
}
