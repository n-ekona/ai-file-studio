import { useEffect, useState } from "react";
import { useStudio } from "../store/useStudio";
import { formatBytes, formatDate, formatNumber, parseDetail, shortPath } from "../lib/format";
import { Icon } from "./icons";
import { isDesktop } from "../lib/bridge";
import { CHANGELOG } from "../lib/changelog";

function ModalShell({
  title,
  icon,
  children,
  footer,
  onClose,
  width,
}: {
  title: string;
  icon?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
  width?: "wide";
}) {
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${width || ""}`}>
        <div className="modal-head">
          <h2>
            {icon ? <Icon name={icon} size={16} /> : null} {title}
          </h2>
          <button className="modal-close" onClick={onClose} aria-label="閉じる">
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/** In-app confirmation sheet; replaces the plain window.confirm box for deletes. */
export function ConfirmDialog() {
  const options = useStudio((s) => s.confirm);

  useEffect(() => {
    if (!options) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStudio.getState().answerConfirm(false);
      if (e.key === "Enter") useStudio.getState().answerConfirm(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [options]);

  if (!options) return null;
  const items = options.items || [];

  return (
    <div
      className="modal-overlay confirm-overlay"
      onMouseDown={(e) => e.target === e.currentTarget && useStudio.getState().answerConfirm(false)}
    >
      <div className={`modal confirm ${options.danger ? "danger" : ""}`} role="alertdialog" aria-label={options.title}>
        <div className="confirm-icon">
          <Icon name={options.danger ? "warning" : "trash"} size={20} />
        </div>
        <h2 className="confirm-title">{options.title}</h2>
        {options.message ? <p className="confirm-message">{options.message}</p> : null}
        {items.length ? (
          <div className="confirm-items">
            {items.slice(0, 6).map((name, i) => (
              <span key={`${name}-${i}`} className="confirm-item" title={name}>
                {name}
              </span>
            ))}
            {items.length > 6 ? <span className="confirm-more">…他 {items.length - 6} 件</span> : null}
          </div>
        ) : null}
        {options.note ? <p className="confirm-note">{options.note}</p> : null}
        <div className="confirm-actions">
          <button className="btn ghost" onClick={() => useStudio.getState().answerConfirm(false)}>
            キャンセル
          </button>
          <button
            className={`btn confirm-ok ${options.danger ? "danger" : "primary"}`}
            autoFocus
            onClick={() => useStudio.getState().answerConfirm(true)}
          >
            {options.confirmLabel || "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useStudio((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => useStudio.getState().dismissToast(t.id)}>
          <Icon name={t.kind === "error" ? "warning" : t.kind === "success" ? "check" : "info"} size={14} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

export function OpsModal() {
  const modal = useStudio((s) => s.modal);
  const operations = useStudio((s) => s.operations);
  if (modal !== "ops") return null;

  return (
    <ModalShell
      title="AI・ファイル操作ログ"
      icon="undo"
      onClose={() => useStudio.getState().setModal(null)}
      footer={
        <>
          <span className="muted tiny">
            AI・手動どちらの移動／コピー／名前変更／フォルダ作成も、ここから「元に戻す」「やり直す」ができます。
            ゴミ箱への移動はWindowsのごみ箱から復元してください。
          </span>
          <button className="btn" onClick={() => useStudio.getState().setModal(null)}>
            閉じる
          </button>
        </>
      }
    >
      <div className="ops-list">
        {operations.map((op) => {
          const detail = parseDetail<Record<string, number>>(op.detail, {});
          const canUndo = Boolean(op.undo?.steps?.length) && !op.undone;
          const canRedo = Boolean(op.undo?.steps?.length) && op.undone;
          return (
            <div key={op.id} className={`op-row ${op.undone ? "undone" : ""}`}>
              <div className="op-main">
                <div className="op-title">
                  <span className={`badge ${op.kind === "ai" ? "ai" : "soft"}`}>{op.kind === "ai" ? "AI" : "手動"}</span>
                  <strong>{op.title}</strong>
                  <span className="muted small">{formatDate(op.at)}</span>
                </div>
                <div className="op-stats">
                  {detail.moved ? <span>{detail.moved} 移動</span> : null}
                  {detail.copied ? <span>{detail.copied} コピー</span> : null}
                  {detail.renamed ? <span>{detail.renamed} 名前変更</span> : null}
                  {detail.folders ? <span>{detail.folders} フォルダ作成</span> : null}
                  {detail.trashed ? <span>{detail.trashed} ゴミ箱</span> : null}
                  {detail.count ? <span>{detail.count} 件</span> : null}
                  {detail.failed ? <span className="warn">{detail.failed} 失敗</span> : null}
                  {op.undone ? <span className="muted">元に戻し済み</span> : null}
                </div>
                {detail.results && Array.isArray(detail.results) && detail.results.length ? (
                  <div className="op-detail">
                    {detail.results.map((r, i) => {
                      if (!r || typeof r !== "object") return null;
                      // 手動の移動／コピーは { src, dest } 形式（AI整理は { from, to }）で記録される。
                      const from = typeof r.from === "string" ? r.from : typeof r.src === "string" ? r.src : "";
                      const to = typeof r.to === "string" ? r.to : typeof r.dest === "string" ? r.dest : "";
                      const error = typeof r.error === "string" ? r.error : r.error ? String(r.error) : "不明なエラー";
                      const label =
                        r.type === "move" ? "移動" : r.type === "copy" ? "コピー" : r.type === "rename" ? "名前変更" : "ファイル";
                      if (!r.ok) {
                        return (
                          <div key={i} className="op-detail-row op-detail-fail">
                            <span className="muted small">{label} の処理中にエラー</span>
                            <span className="op-detail-msg">{error}</span>
                          </div>
                        );
                      }
                      if (r.type === "create_folder") {
                        return (
                          <div key={i} className="op-detail-row">
                            <span className="muted small">フォルダ作成</span>
                            <span className="op-detail-path">{shortPath(from || r.path)}</span>
                          </div>
                        );
                      }
                      if (r.type === "trash") {
                        return null;
                      }
                      if (r.skipped) {
                        return (
                          <div key={i} className="op-detail-row">
                            <span className="muted small">{label}</span>
                            <span className="op-detail-path">{shortPath(from)}</span>
                            <span className="muted small">同じフォルダのためスキップ</span>
                          </div>
                        );
                      }
                      if (!from && !to) return null;
                      return (
                        <div key={i} className="op-detail-row">
                          <span className="muted small">{label}</span>
                          <span className="op-detail-path">{shortPath(from)}</span>
                          {to ? (
                            <>
                              <Icon name="arrow-right" size={11} className="op-detail-arrow" />
                              <span className="op-detail-path">{shortPath(to)}</span>
                            </>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
              <div className="op-buttons">
                <button
                  className="btn ghost small"
                  disabled={!canUndo}
                  title={canUndo ? "この操作を元に戻す" : "この操作は元に戻せません"}
                  onClick={() => void useStudio.getState().undoOperation(op.id)}
                >
                  <Icon name="undo" size={13} /> 元に戻す
                </button>
                <button
                  className="btn ghost small"
                  disabled={!canRedo}
                  title={canRedo ? "この操作をやり直す" : "やり直せる操作がありません"}
                  onClick={() => void useStudio.getState().redoOperation(op.id)}
                >
                  <Icon name="forward" size={13} /> やり直す
                </button>
              </div>
            </div>
          );
        })}
        {!operations.length ? <p className="muted">まだ操作履歴はありません。</p> : null}
      </div>
    </ModalShell>
  );
}

export function DuplicatesModal() {
  const modal = useStudio((s) => s.modal);
  const groups = useStudio((s) => s.duplicateGroups);
  const busy = useStudio((s) => s.duplicateBusy);
  const api = useStudio((s) => s.api);
  if (modal !== "duplicates") return null;

  const totalWasted = (groups || []).reduce((sum, g) => sum + g.size * (g.count - 1), 0);

  return (
    <ModalShell
      title="重複ファイル"
      icon="copy"
      width="wide"
      onClose={() => useStudio.getState().setModal(null)}
      footer={<span className="muted tiny">完全一致（SHA-256）で検出しています。削除は必ずWindowsのごみ箱へ移動します。</span>}
    >
      {busy ? (
        <div className="busy-box">
          <span className="spinner" /> ハッシュを計算して重複を検出しています…
        </div>
      ) : (
        <>
          <p className="muted small">
            {groups?.length || 0} グループ · 削減可能 {formatBytes(totalWasted)}
          </p>
          <div className="dup-list">
            {(groups || []).map((g) => (
              <div key={g.hash} className="dup-group">
                <div className="dup-head">
                  <strong>{formatBytes(g.size)}</strong>
                  <span className="muted small">{g.count}件 · {g.hash.slice(0, 16)}…</span>
                </div>
                {g.paths.map((p, i) => (
                  <div key={p} className="dup-path">
                    <span className="mono small">{p}</span>
                    {i === 0 ? (
                      <span className="badge soft">保持</span>
                    ) : (
                      <button
                        className="btn ghost small danger"
                        onClick={async () => {
                          const ok = await useStudio.getState().askConfirm({
                            title: "ゴミ箱へ移動しますか？",
                            items: [p.split(/[\\/]/).pop() || p],
                            note: "ゴミ箱から復元できます。",
                            confirmLabel: "ゴミ箱へ移動",
                          });
                          if (!ok) return;
                          void api?.trash([p]).then(() => {
                            useStudio.getState().toast("ゴミ箱へ移動しました", "success");
                            void useStudio.getState().findDuplicates();
                          });
                        }}
                      >
                        <Icon name="trash" size={12} /> ゴミ箱
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {groups && !groups.length ? <p className="muted">重複ファイルは見つかりませんでした。</p> : null}
          </div>
        </>
      )}
    </ModalShell>
  );
}

export function WorkspaceModal() {
  const modal = useStudio((s) => s.modal);
  const draft = useStudio((s) => s.editingWorkspace);
  const [name, setName] = useState(draft?.name || "");
  const [icon, setIcon] = useState(draft?.icon || "⭐");
  const [color, setColor] = useState(draft?.color || "#6ea8fe");
  const [roots, setRoots] = useState<string[]>(draft?.roots || []);
  const [manual, setManual] = useState("");

  // The modal stays mounted while closed, so the state has to be refilled from the
  // workspace being edited — otherwise saving an existing workspace wrote back []
  // and its registered folders disappeared.
  useEffect(() => {
    setName(draft?.name || "");
    setIcon(draft?.icon || "⭐");
    setColor(draft?.color || "#6ea8fe");
    setRoots(draft?.roots || []);
    setManual("");
  }, [draft]);

  if (modal !== "workspace" || !draft) return null;

  const editing = Boolean(draft.id);

  return (
    <ModalShell
      title={editing ? "ワークスペースを編集" : "ワークスペースを作成"}
      icon="star"
      onClose={() => useStudio.getState().setModal(null)}
      footer={
        <>
          {editing ? (
            <button
              className="btn ghost small danger"
              onClick={() => {
                if (!window.confirm(`「${draft.name}」を削除しますか？（実ファイルは削除されません）`)) return;
                void useStudio.getState().deleteWorkspace(draft.id);
              }}
            >
              削除
            </button>
          ) : (
            <span />
          )}
          <div className="inline">
            <button className="btn ghost" onClick={() => useStudio.getState().setModal(null)}>
              キャンセル
            </button>
            <button
              className="btn primary"
              disabled={!name.trim()}
              onClick={() =>
                void useStudio.getState().saveWorkspace({
                  id: draft.id || `ws_${Date.now().toString(36)}`,
                  name: name.trim(),
                  icon,
                  color,
                  roots,
                  createdAt: draft.createdAt || Date.now(),
                })
              }
            >
              保存
            </button>
          </div>
        </>
      }
    >
      <div className="settings-form">
        <p className="muted small">
          ワークスペースは実フォルダではありません。複数の場所にあるフォルダを、仕事・プロジェクト単位で1つの空間として表示します。ファイルは移動されません。
        </p>
        <div className="field-row">
          <label className="field">
            <span>名前</span>
            <input value={name} placeholder="例: YouTube制作" onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
          <label className="field narrow">
            <span>アイコン</span>
            <div className="emoji-row">
              {["⭐", "🎬", "🧊", "🎓", "💼", "🎨", "🎧", "🤖"].map((e) => (
                <button key={e} className={`emoji-btn ${icon === e ? "active" : ""}`} onClick={() => setIcon(e)}>
                  {e}
                </button>
              ))}
              {icon.startsWith("img:") ? (
                <img className="emoji-btn ws-avatar" src={useStudio.getState().api?.fileUrl(icon.slice(4))} alt="" />
              ) : null}
              <button
                className="emoji-btn"
                title="画像をアイコンにする"
                onClick={async () => {
                  if (!isDesktop) {
                    useStudio.getState().toast("画像の選択はデスクトップ版で利用できます", "info");
                    return;
                  }
                  const picked = await useStudio.getState().api?.pickFiles();
                  if (picked?.[0]) setIcon(`img:${picked[0]}`);
                }}
              >
                🖼
              </button>
            </div>
          </label>
        </div>
        <label className="field">
          <span>アクセントカラー</span>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </label>

        <div className="field">
          <span>表示対象フォルダ（複数可）</span>
          <div className="root-list">
            {roots.map((r) => (
              <div key={r} className="root-row">
                <Icon name="folder" size={13} />
                <span className="mono">{r}</span>
                <button className="icon-btn tiny" onClick={() => setRoots(roots.filter((x) => x !== r))}>
                  <Icon name="x" size={11} />
                </button>
              </div>
            ))}
            {!roots.length ? <p className="muted small">まだフォルダがありません。ローカルディスク・外付け・NAS・UNCパスを追加できます。</p> : null}
          </div>
          <div className="inline">
            <button
              className="btn ghost small"
              onClick={async () => {
                if (!isDesktop) {
                  useStudio.getState().toast("フォルダ選択はデスクトップ版で利用できます", "info");
                  return;
                }
                const api = useStudio.getState().api!;
                const picked = await api.pickFolder("ワークスペースに追加するフォルダ", true);
                if (picked.length) setRoots([...new Set([...roots, ...picked])]);
              }}
            >
              <Icon name="plus" size={13} /> フォルダを選択
            </button>
            <input
              className="manual-path"
              placeholder="またはパスを直接入力（例: \\NAS\Share\Materials）"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && manual.trim()) {
                  setRoots([...new Set([...roots, manual.trim()])]);
                  setManual("");
                }
              }}
            />
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

export function Onboarding() {
  const modal = useStudio((s) => s.modal);
  const boot = useStudio((s) => s.boot);
  const providers = useStudio((s) => s.providers);
  const workspaces = useStudio((s) => s.workspaces);
  const [step, setStep] = useState(0);
  if (modal !== "onboarding") return null;

  const finish = () => {
    void useStudio.getState().patchSettings({ onboarded: true });
    useStudio.getState().setModal(null);
  };

  const steps = [
    {
      title: "フォルダを追加",
      body: (
        <>
          <p>まずは仕事やプロジェクトのフォルダを開きましょう。ドライブ・外付けSSD・NAS（UNCパス）もそのまま扱えます。</p>
          <div className="onboard-actions">
            <button
              className="btn primary"
              onClick={async () => {
                if (!isDesktop) {
                  useStudio.getState().toast("デスクトップ版でフォルダを選択できます", "info");
                  return;
                }
                const api = useStudio.getState().api!;
                const picked = await api.pickFolder("フォルダを開く", true);
                if (picked[0]) {
                  await useStudio.getState().openFolder(picked[0]);
                  setStep(1);
                }
              }}
            >
              <Icon name="folder" size={14} /> フォルダを開く
            </button>
            <span className="muted small">現在: {boot?.home}</span>
          </div>
        </>
      ),
    },
    {
      title: "ワークスペースを作成",
      body: (
        <>
          <p>
            複数のフォルダを横断して1つの「仕事」として扱えます。例: プロジェクト、素材、納品先をまとめて「YouTube制作」。
          </p>
          <div className="onboard-actions">
            <button
              className="btn primary"
              onClick={() => {
                useStudio.setState({
                  editingWorkspace: { id: "", name: "", icon: "⭐", color: "#6ea8fe", roots: [] },
                  modal: "workspace",
                });
              }}
            >
              <Icon name="plus" size={14} /> ワークスペースを作成
            </button>
            <span className="muted small">{workspaces.length}件 作成済み</span>
          </div>
        </>
      ),
    },
    {
      title: "AIを設定（任意）",
      body: (
        <>
          <p>
            Lemonade / Ollama / LM Studio などのローカルLLM、またはOpenAI互換APIを追加すると、AI整理・解析・自然言語検索が使えます。
            <strong>AIなしでもファイル管理はすべて使えます。</strong>
          </p>
          <div className="onboard-actions">
            <button className="btn primary" onClick={() => useStudio.getState().setModal("settings")}>
              <Icon name="sparkles" size={14} /> AIを設定
            </button>
            <span className="muted small">{providers.length ? `${providers.length}件 設定済み` : "未設定"}</span>
          </div>
        </>
      ),
    },
  ];

  const current = steps[step];

  return (
    <div className="modal-overlay">
      <div className="modal onboarding">
        <div className="onboard-brand">
          <div className="brand-mark">AI</div>
          <div>
            <h2>AI File Studio</h2>
            <p className="muted small">大量のファイルを、人間とAIが一緒に理解するための環境</p>
          </div>
        </div>
        <div className="onboard-steps">
          {steps.map((s, i) => (
            <div key={s.title} className={`onboard-step ${i === step ? "active" : ""} ${i < step ? "done" : ""}`}>
              <span className="step-no">{i < step ? "✓" : i + 1}</span>
              <span>{s.title}</span>
            </div>
          ))}
        </div>
        <div className="onboard-body">
          <h3>{current.title}</h3>
          {current.body}
        </div>
        <div className="onboard-foot">
          <button className="btn ghost small" onClick={finish}>
            あとで設定する
          </button>
          <div className="inline">
            {step > 0 ? (
              <button className="btn ghost" onClick={() => setStep(step - 1)}>
                戻る
              </button>
            ) : null}
            {step < steps.length - 1 ? (
              <button className="btn primary" onClick={() => setStep(step + 1)}>
                次へ
              </button>
            ) : (
              <button className="btn primary" onClick={finish}>
                はじめる
              </button>
            )}
          </div>
        </div>
        <p className="muted tiny onboard-hint">
          {formatNumber(boot?.drives.length || 0)} ドライブ検出 · サムネイル {formatNumber(boot?.thumbStats.count || 0)}件キャッシュ済み
        </p>
      </div>
    </div>
  );
}

export function Dialogs() {
  return (
    <>
      <OpsModal />
      <DuplicatesModal />
      <WorkspaceModal />
      <Onboarding />
      <ChangelogModal />
      <ConfirmDialog />
    </>
  );
}

function ChangelogModal() {
  const modal = useStudio((s) => s.modal);
  const version = useStudio((s) => s.boot?.version);
  if (modal !== "changelog") return null;
  return (
    <ModalShell
      title="更新履歴"
      icon="info"
      width="wide"
      onClose={() => useStudio.getState().setModal(null)}
      footer={<button className="btn" onClick={() => useStudio.getState().setModal(null)}>閉じる</button>}
    >
      <div className="changelog-list">
        {CHANGELOG.map((entry) => (
          <section key={entry.version} className={`changelog-entry ${entry.version === version ? "current" : ""}`}>
            <div className="changelog-head">
              <span className="changelog-version">v{entry.version}</span>
              {entry.version === version ? <span className="badge soft">今のバージョン</span> : null}
              <span className="changelog-date">{entry.date}</span>
            </div>
            <ul>
              {entry.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </ModalShell>
  );
}
