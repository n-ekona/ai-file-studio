import { useEffect, useMemo, useState } from "react";
import { useStudio } from "../store/useStudio";
import { Icon } from "./icons";
import { basename, formatBytes } from "../lib/format";
import { isDesktop } from "../lib/bridge";

function Section({
  title,
  icon,
  action,
  children,
  defaultOpen = true,
}: {
  title: string;
  icon: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`side-section ${open ? "open" : ""}`}>
      <div className="side-head">
        <button className="side-title" onClick={() => setOpen((v) => !v)}>
          <Icon name={open ? "down" : "chevron"} size={13} />
          <Icon name={icon} size={14} />
          <span>{title}</span>
        </button>
        {action}
      </div>
      {open ? <div className="side-body">{children}</div> : null}
    </div>
  );
}

/** One drive row: used / total in numbers plus a bar. */
function DriveRow({ drive }: { drive: string }) {
  const api = useStudio((s) => s.api);
  const epoch = useStudio((s) => s.thumbEpoch);
  const current = useStudio((s) => s.view.path);
  const [usage, setUsage] = useState<{ total: number; free: number; used: number } | null>(null);
  const active = !!current && current.slice(0, 3).toUpperCase() === drive.toUpperCase();

  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api
      .diskUsage(drive)
      .then((value) => {
        if (alive) setUsage(value);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, drive, epoch]);

  const ratio = usage && usage.total ? Math.min(1, usage.used / usage.total) : 0;
  const tone = ratio >= 0.95 ? "full" : ratio >= 0.8 ? "warn" : "";

  return (
    <button
      className={`side-item drive-item ${active ? "active" : ""}`}
      onClick={() => void useStudio.getState().openFolder(drive)}
      title={
        usage
          ? `${drive} 使用 ${formatBytes(usage.used)} / ${formatBytes(usage.total)}・空き ${formatBytes(usage.free)}`
          : drive
      }
    >
      <span className="drive-head">
        <Icon name="drive" size={14} />
        <span className="side-label">{drive}</span>
        <span className="drive-usage-text">
          {usage ? `${formatBytes(usage.used)} / ${formatBytes(usage.total)}` : "—"}
        </span>
      </span>
      <span className="usage-track">
        <span className={`usage-fill ${tone}`} style={{ width: `${Math.round(ratio * 100)}%` }} />
      </span>
    </button>
  );
}

export function Sidebar() {
  const workspaces = useStudio((s) => s.workspaces);
  const smartViews = useStudio((s) => s.smartViews);
  const tagCloud = useStudio((s) => s.tagCloud);
  const view = useStudio((s) => s.view);
  const apps = useStudio((s) => s.apps);
  const boot = useStudio((s) => s.boot);
  const settings = useStudio((s) => s.settings);
  const [filter, setFilter] = useState("");

  const drives = boot?.drives || [];
  const tags = useMemo(() => {
    const seen = new Map<string, { tag: string; count: number; ai: number }>();
    for (const t of tagCloud) seen.set(t.tag, t);
    return [...seen.values()].slice(0, filter ? 200 : 24);
  }, [tagCloud, filter]);

  const activeWorkspace = view.kind === "workspace" ? view.id : null;

  return (
    <aside className="sidebar">
      <button
        className="sidebar-collapse"
        title="サイドバーをたたむ"
        aria-label="サイドバーをたたむ"
        onClick={() => void useStudio.getState().patchSettings({ sidebarOpen: false })}
      >
        <Icon name="collapse" size={13} />
      </button>
      <div className="side-scroll">
        <Section
          title="ワークスペース"
          icon="star"
          action={
            <button
              className="icon-btn small"
              title="ワークスペースを作成"
              onClick={() => {
                useStudio.setState({ editingWorkspace: { id: "", name: "", icon: "⭐", color: "#6ea8fe", roots: [] }, modal: "workspace" });
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          }
        >
          {workspaces.length === 0 ? (
            <p className="side-empty">複数のフォルダを1つの作業空間としてまとめられます。</p>
          ) : null}
          {workspaces.map((ws, index) => (
            <div key={ws.id} className={`side-item ws ${activeWorkspace === ws.id ? "active" : ""}`}>
              <button className="side-item-main" onClick={() => void useStudio.getState().openWorkspace(ws.id)} title={ws.roots.join("\n")}>
                {ws.icon?.startsWith("img:") ? (
                  <img className="ws-avatar" src={useStudio.getState().api?.fileUrl(ws.icon.slice(4))} alt="" />
                ) : (
                  <span className="ws-icon" style={{ color: ws.color }}>
                    {ws.icon || "⭐"}
                  </span>
                )}
                <span className="side-label">{ws.name}</span>
                <span className="side-count">{ws.roots.length}</span>
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="上へ移動"
                disabled={index === 0}
                onClick={() => void useStudio.getState().moveWorkspace(ws.id, -1)}
              >
                <Icon name="up" size={11} />
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="下へ移動"
                disabled={index === workspaces.length - 1}
                onClick={() => void useStudio.getState().moveWorkspace(ws.id, 1)}
              >
                <Icon name="down" size={11} />
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="編集"
                onClick={() => useStudio.setState({ editingWorkspace: { ...ws }, modal: "workspace" })}
              >
                <Icon name="edit" size={12} />
              </button>
            </div>
          ))}
        </Section>

        <Section title="ピン留め" icon="pin">
          {(settings.pinnedPaths || []).length === 0 ? (
            <p className="side-empty">ファイルやフォルダを右クリック →「ピン留め」で、ここからすぐ開けます（フォルダは中身を開きます）。</p>
          ) : null}
          {(settings.pinnedPaths || []).map((p, index, pins) => (
            <div key={p} className="side-item pinned">
              <button
                className="side-item-main"
                title={p}
                onClick={() => void useStudio.getState().openPinned(p)}
              >
                <Icon name={p === "::trash" ? "trash" : "pin"} size={13} />
                <span className="side-label">{p === "::trash" ? "ゴミ箱" : basename(p) || p}</span>
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="上へ移動"
                disabled={index === 0}
                onClick={() => void useStudio.getState().movePin(p, -1)}
              >
                <Icon name="up" size={11} />
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="下へ移動"
                disabled={index === pins.length - 1}
                onClick={() => void useStudio.getState().movePin(p, 1)}
              >
                <Icon name="down" size={11} />
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="ピン留めを解除"
                onClick={() => void useStudio.getState().togglePin(p)}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          ))}
          <button
            className="side-item muted"
            onClick={async () => {
              if (!isDesktop) {
                useStudio.getState().toast("フォルダ選択はデスクトップ版で利用できます", "info");
                return;
              }
              const api = useStudio.getState().api!;
              const picked = await api.pickFolder("ピン留めするフォルダを選択", false);
              if (picked[0]) void useStudio.getState().togglePin(picked[0]);
            }}
          >
            <Icon name="plus" size={14} />
            <span className="side-label">フォルダを追加…</span>
          </button>
        </Section>

        <Section title="予定" icon="calendar">
          <button
            className={`side-item ${view.kind === "calendar" ? "active" : ""}`}
            onClick={() => void useStudio.getState().openCalendar()}
            title="Google カレンダー・Notion の予定を表示"
          >
            <Icon name="calendar" size={14} />
            <span className="side-label">予定を見る</span>
          </button>
        </Section>

        <Section title="アプリ" icon="grid">
          <button
            className={`side-item ${view.kind === "apps" ? "active" : ""}`}
            onClick={() => void useStudio.getState().openApps()}
            title="インストール済みのアプリをまとめて起動"
          >
            <Icon name="grid" size={14} />
            <span className="side-label">アプリ一覧</span>
            {apps.length ? <span className="side-count">{apps.length}</span> : null}
          </button>
        </Section>

        <Section title="フォルダ / ドライブ" icon="folder">
          {boot?.home ? (
            <button className="side-item" onClick={() => void useStudio.getState().openFolder(boot.home)}>
              <Icon name="folder" size={14} />
              <span className="side-label">ホーム</span>
              <span className="side-path">{basename(boot.home)}</span>
            </button>
          ) : null}
          {drives.map((d) => (
            <DriveRow key={d} drive={d} />
          ))}
        </Section>

        <Section title="スマートビュー" icon="search">
          {smartViews.map((sv) => (
            <div
              key={sv.id}
              className={`side-item ${view.kind === "smart" && view.id === sv.id ? "active" : ""}`}
            >
              <button className="side-item-main" onClick={() => void useStudio.getState().openSmartView(sv.id)}>
                <span className="side-glyph">{sv.icon}</span>
                <span className="side-label">{sv.name}</span>
              </button>
              <button
                className="icon-btn tiny hover-only"
                title="このビューを削除"
                onClick={(e) => {
                  e.stopPropagation();
                  void useStudio.getState().api?.deleteSmartView(sv.id).then((list) => useStudio.setState({ smartViews: list }));
                }}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          ))}
          <button
            className="side-item muted"
            onClick={() => {
              const current = view.query;
              if (!current) {
                useStudio.getState().toast("検索結果を表示してから保存できます", "info");
                return;
              }
              const name = window.prompt("スマートビュー名", view.label.replace(/^🔎\s*/, ""));
              if (!name) return;
              void useStudio.getState().saveSmartView({
                id: `sv_${Date.now().toString(36)}`,
                name,
                icon: "🔎",
                query: current,
              });
            }}
          >
            <Icon name="plus" size={14} />
            <span className="side-label">現在の検索を保存</span>
          </button>
          <button className="side-item muted" onClick={() => void useStudio.getState().findDuplicates()}>
            <Icon name="copy" size={14} />
            <span className="side-label">重複ファイルを検出</span>
          </button>
        </Section>

        <Section title="タグ" icon="tag" defaultOpen={false}>
          <input
            className="side-filter"
            placeholder="タグを絞り込み"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="tag-cloud">
            {tags.map((t) => (
              <button key={t.tag} className="tag-chip side" onClick={() => void useStudio.getState().openTag(t.tag)}>
                #{t.tag}
                <span className="tag-count">{t.count}</span>
                {t.ai > 0 ? <span className="tag-ai" title="AIが付与したタグを含みます">✦</span> : null}
              </button>
            ))}
            {!tags.length ? <p className="side-empty">AI解析やタグ付けをすると、ここから絞り込めます。</p> : null}
          </div>
        </Section>

        <Section title="AI" icon="sparkles">
          <button className="side-item" onClick={() => void useStudio.getState().openQuery({ untagged: true, roots: settings.allowedRoots }, "📥 AI整理箱（未整理）")}>
            <Icon name="inbox" size={14} />
            <span className="side-label">AI整理箱</span>
          </button>
          <button className="side-item" onClick={() => void useStudio.getState().scanIndex()}>
            <Icon name="scan" size={14} />
            <span className="side-label">インデックス作成</span>
          </button>
          <button className="side-item" onClick={() => useStudio.getState().setModal("settings")}>
            <Icon name="settings" size={14} />
            <span className="side-label">AIを設定</span>
          </button>
          <div className="side-note">
            <Icon name="shield" size={12} /> ファイル操作は許可フォルダ内のみ・削除はゴミ箱のみ
          </div>
        </Section>
      </div>
    </aside>
  );
}
