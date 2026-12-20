import { useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { AiAction, ChatMessage, OrganizeOperation, Proposal } from "../lib/types";
import { basename } from "../lib/format";
import { Icon } from "./icons";

const QUICK = [
  "このフォルダには何が入ってる？",
  "1GB以上の動画を見せて",
  "最近変更されたファイルは？",
  "このフォルダを整理して",
];

function ProposalCard({ proposal }: { proposal: Proposal }) {
  const [selected, setSelected] = useState<Set<number>>(() => {
    const set = new Set<number>();
    proposal.operations.forEach((op, i) => {
      if ((op.confidence ?? 1) >= 0.6 || op.type === "create_folder") set.add(i);
    });
    return set;
  });
  const [expanded, setExpanded] = useState(true);

  const grouped = useMemo(() => {
    const map = new Map<string, { index: number; op: OrganizeOperation }[]>();
    proposal.operations.forEach((op, index) => {
      const key =
        op.type === "create_folder"
          ? `📁 ${basename(op.destination || "")}`
          : op.destination
            ? `📁 ${op.destination.split(/[\\/]/).filter(Boolean).slice(-2, -1)[0] || basename(op.destination)}`
            : op.type;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push({ index, op });
    });
    return [...map.entries()];
  }, [proposal]);

  const toggle = (i: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };

  const runSelected = () => {
    const ops = proposal.operations.filter((_, i) => selected.has(i));
    if (!ops.length) {
      useStudio.getState().toast("実行する操作を選択してください", "info");
      return;
    }
    if (!window.confirm(`${ops.length}件の操作を実行します。\n\n実行後もAI操作ログから元に戻せます（ゴミ箱移動を除く）。`)) return;
    void useStudio.getState().executeProposal(ops);
  };

  return (
    <div className="proposal">
      <div className="proposal-head">
        <div>
          <h4>
            <Icon name="sparkles" size={14} /> AI整理案
          </h4>
          <p className="muted small">
            {proposal.provider} · {proposal.model} {proposal.local ? "（ローカル）" : "（外部API）"} · {Math.round((proposal.elapsedMs || 0) / 100) / 10}s
          </p>
        </div>
        <button className="icon-btn" onClick={() => useStudio.getState().dismissProposal()} title="閉じる">
          <Icon name="x" size={14} />
        </button>
      </div>
      <p className="proposal-summary">{proposal.summary}</p>

      {proposal.analysis?.byKind ? (
        <div className="proposal-analysis">
          {Object.entries(proposal.analysis.byKind)
            .filter(([, v]) => Number(v) > 0)
            .map(([k, v]) => (
              <span key={k} className="pill subtle">
                {k} {v}
              </span>
            ))}
        </div>
      ) : null}

      <div className="proposal-actions">
        <button className="btn ghost small" onClick={() => setExpanded((v) => !v)}>
          {expanded ? "詳細を閉じる" : "詳細を表示"}
        </button>
        <button
          className="btn ghost small"
          onClick={() =>
            setSelected((prev) =>
              prev.size === proposal.operations.length
                ? new Set()
                : new Set(proposal.operations.map((_, i) => i)),
            )
          }
        >
          {selected.size === proposal.operations.length ? "全解除" : "全選択"}
        </button>
        <span className="muted small">
          {selected.size} / {proposal.operations.length} 件選択
        </span>
      </div>

      {expanded ? (
        <div className="proposal-groups">
          {grouped.map(([label, ops]) => (
            <div key={label} className="proposal-group">
              <div className="proposal-group-head">
                <strong>{label}</strong>
                <span className="muted small">{ops.length}件</span>
              </div>
              <ul>
                {ops.map(({ index, op }) => {
                  const low = (op.confidence ?? 1) < 0.6;
                  return (
                    <li key={index} className={low ? "low" : ""}>
                      <label>
                        <input type="checkbox" checked={selected.has(index)} onChange={() => toggle(index)} />
                        <span className="op-name">
                          {op.type === "create_folder"
                            ? `フォルダ作成: ${basename(op.destination || "")}`
                            : op.source
                              ? basename(op.source)
                              : op.type}
                        </span>
                        {low ? <span className="badge low-conf">確信度 低</span> : null}
                        {op.reason ? <span className="op-reason">{op.reason}</span> : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {proposal.unclassified.length ? (
            <div className="proposal-unclassified">
              <Icon name="info" size={13} /> 判断できないため未分類として残すファイル: {proposal.unclassified.length}件
            </div>
          ) : null}
          {proposal.rejected?.length ? (
            <div className="proposal-unclassified">
              <Icon name="warning" size={13} /> 安全チェックで除外: {proposal.rejected.length}件（{proposal.rejected[0].reason}）
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="proposal-run">
        <button className="btn primary" onClick={runSelected} disabled={!selected.size}>
          <Icon name="check" size={14} /> 選択した操作を実行 ({selected.size})
        </button>
        <button className="btn ghost" onClick={() => useStudio.getState().dismissProposal()}>
          キャンセル
        </button>
      </div>
      <p className="muted tiny">※ 実行内容はAI操作ログに記録され、Undoできます（ゴミ箱への移動を除く）</p>
    </div>
  );
}

const ACTION_LABEL: Record<AiAction["type"], string> = {
  move: "移動",
  copy: "コピー",
  create_folder: "フォルダ作成",
  rename: "名前変更",
  trash: "ゴミ箱へ",
};

/**
 * The AI never touches files itself: write tool calls arrive here as a review card and
 * only the 実行 button applies them (through the same validated pipeline as manual actions).
 */
function ChatActionCard({ message }: { message: ChatMessage }) {
  const actions = message.actions || [];
  const state = message.actionState || "pending";
  const run = (fn: () => void) => () => fn();

  return (
    <div className={`chat-actions ${state}`}>
      <div className="chat-actions-head">
        <Icon name="sparkles" size={13} />
        <strong>AIが用意した操作 {actions.length}件</strong>
        <span className="muted tiny">
          {state === "done"
            ? message.actionUndone
              ? "元に戻し済み"
              : "実行済み"
            : state === "dismissed"
              ? "取り消し済み"
              : state === "running"
                ? "実行中…"
                : "承認待ち"}
        </span>
      </div>
      <ul>
        {actions.slice(0, 12).map((a, i) => (
          <li key={i}>
            <span className={`action-type ${a.type}`}>{ACTION_LABEL[a.type]}</span>
            <span className="action-path" title={a.source ? `${a.source} → ${a.destination}` : a.destination}>
              {a.type === "create_folder"
                ? `📁 ${basename(a.destination || "")}`
                : a.type === "trash"
                  ? `🗑 ${basename(a.source || "")}`
                  : `${basename(a.source || "")} → ${(a.destination || "").split(/[\\/]/).filter(Boolean).slice(-2).join("\\")}`}
            </span>
            {a.reason ? <span className="muted tiny">{a.reason}</span> : null}
          </li>
        ))}
      </ul>
      {actions.length > 12 ? <p className="muted tiny">…他{actions.length - 12}件</p> : null}
      {message.actionError ? <p className="action-error">{message.actionError}</p> : null}
      <div className="chat-actions-run">
        {state === "pending" ? (
          <>
            <button
              className="btn primary small"
              onClick={run(() => void useStudio.getState().executeChatActions(message.id))}
            >
              <Icon name="check" size={12} /> 承認して実行
            </button>
            <button className="btn ghost small" onClick={run(() => useStudio.getState().dismissChatActions(message.id))}>
              非承認
            </button>
          </>
        ) : state === "running" ? (
          <span className="muted tiny">
            <span className="spinner tiny" /> 実行しています…
          </span>
        ) : state === "done" && message.operationId && !message.actionUndone ? (
          <button
            className="btn ghost small"
            onClick={run(() => void useStudio.getState().undoChatAction(message.id))}
          >
            <Icon name="undo" size={12} /> 元に戻す
          </button>
        ) : null}
      </div>
      <p className="muted tiny">※ 承認するまでファイルは変更されません。実行後も「元に戻す」で復元できます。</p>
    </div>
  );
}

export function AIPanel() {
  const chat = useStudio((s) => s.chat);
  const chatBusy = useStudio((s) => s.chatBusy);
  const providers = useStudio((s) => s.providers);
  const settings = useStudio((s) => s.settings);
  const proposal = useStudio((s) => s.proposal);
  const proposalBusy = useStudio((s) => s.proposalBusy);
  const aiProgress = useStudio((s) => s.aiProgress);
  const aiAnalyzing = useStudio((s) => s.aiAnalyzing);
  const [text, setText] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  const active = providers.find((p) => p.id === settings.providerOrder[0]) || providers[0];
  const [stats, setStats] = useState<{ ramTotal: number; ramUsed: number; npu: number | null } | null>(null);

  useEffect(() => {
    if (!active?.local || !window.api) return;
    let alive = true;
    const tick = async () => {
      try {
        const next = await window.api!.systemStats({ npu: true });
        if (alive) setStats(next);
      } catch {
        /* 使用率は補助情報なので失敗しても表示だけ止める */
      }
    };
    void tick();
    const id = window.setInterval(tick, 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [active?.id, active?.local]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [chat.length, proposal, chatBusy]);

  const send = () => {
    const value = text.trim();
    if (!value || chatBusy) return;
    setText("");
    void useStudio.getState().sendChat(value);
  };

  return (
    <div className="ai-panel">
      <div className="ai-head">
        <div className="ai-provider">
          {active ? (
            <>
              <span className={`dot ${active.local ? "local" : "remote"}`} />
              <select
                value={active.id}
                onChange={(e) =>
                  void useStudio.getState().patchSettings({
                    providerOrder: [e.target.value, ...settings.providerOrder.filter((id) => id !== e.target.value)],
                  })
                }
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.model ? `· ${p.model}` : ""}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <button className="btn ghost small" onClick={() => useStudio.getState().setModal("settings")}>
              <Icon name="plus" size={13} /> AIプロバイダーを追加
            </button>
          )}
        </div>
        <div className="ai-head-actions">
          <button className="icon-btn" title="チャットをクリア" onClick={() => useStudio.getState().clearChat()}>
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      {active && !active.local ? (
        <div className="privacy-banner">
          <Icon name="wifi" size={12} /> このAIは外部APIです。ファイル名・メタデータ（画像解析時は画像）が外部に送信されます。
        </div>
      ) : active ? (
        <div className="privacy-banner local">
          <Icon name="shield" size={12} /> ローカルAI（{active.name}）を使用中。データはPC外へ送信されません。
        </div>
      ) : null}

      <div className="ai-scroll" ref={scroller}>
        {chat.map((m) => (
          <div key={m.id} className={`msg ${m.role} ${m.error ? "error" : ""}`}>
            <div className="msg-role">{m.role === "user" ? "あなた" : "AI"}</div>
            <div className="msg-body">
              {m.pending ? (
                <span className="thinking">
                  <span className="spinner tiny" /> 考えています…
                </span>
              ) : (
                <div className="msg-text">{m.content}</div>
              )}
              {m.trace?.length ? (
                <details className="msg-trace">
                  <summary>使用したツール {m.trace.length}件</summary>
                  {m.trace.map((t, i) => (
                    <div key={i} className="trace-row">
                      <code>{t.name}</code>
                      <span className="muted">{t.result}</span>
                    </div>
                  ))}
                </details>
              ) : null}
              {m.files?.length ? (
                <div className="msg-files">
                  <button
                    className="btn ghost small"
                    onClick={() => void useStudio.getState().openPaths(m.files!, `✨ AIの抽出結果（${m.files!.length}件）`)}
                  >
                    <Icon name="layers" size={12} /> {m.files.length}件をファイル一覧に表示
                  </button>
                </div>
              ) : null}
              {m.actions?.length ? <ChatActionCard message={m} /> : null}
            </div>
          </div>
        ))}

        {proposalBusy ? (
          <div className="ai-busy">
            <span className="spinner" /> ファイルを分析して整理案を作成しています…
          </div>
        ) : null}

        {aiAnalyzing || aiProgress ? (
          <div className="ai-progress">
            <div className="ai-progress-head">
              <Icon name="sparkles" size={13} /> {aiAnalyzing || "AI解析中"}
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{ width: `${aiProgress?.total ? Math.round(((aiProgress.index ?? 0) / aiProgress.total) * 100) : 8}%` }}
              />
            </div>
            <div className="muted tiny">
              {aiProgress?.file ? basename(aiProgress.file) : ""} {aiProgress?.total ? `${(aiProgress.index ?? 0) + 1}/${aiProgress.total}` : ""}
            </div>
            {aiProgress?.provider ? (
              <div className="muted tiny">
                {aiProgress.provider} · {aiProgress.model}
              </div>
            ) : null}
          </div>
        ) : null}

        {proposal ? <ProposalCard proposal={proposal} /> : null}
      </div>

      <div className="ai-quick">
        {QUICK.map((q) => (
          <button key={q} className="quick-chip" onClick={() => setText(q)}>
            {q}
          </button>
        ))}
      </div>

      <div className="ai-input">
        <textarea
          value={text}
          placeholder={active ? "AIに質問・整理を依頼… (Enterで送信)" : "AI未設定でもファイル閲覧は使えます。AIを設定すると質問できます。"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          rows={2}
        />
        <div className="ai-input-actions">
          <button
            className="btn ghost small"
            title="このフォルダの整理案を作る"
            onClick={() => void useStudio.getState().proposeOrganization()}
            disabled={proposalBusy || !active}
          >
            <Icon name="sparkles" size={13} /> 整理案
          </button>
          <button className="btn primary small" onClick={send} disabled={chatBusy || !text.trim()}>
            <Icon name="send" size={13} /> 送信
          </button>
        </div>
        {active?.local ? (
          <div className="ai-stats" title="NPU使用率とメモリ使用量（2秒ごとに更新）">
            <span>NPU使用率 {stats?.npu != null ? `${stats.npu.toFixed(1)}%` : "--"}</span>
            <span>
              RAM使用量{" "}
              {stats
                ? `${(stats.ramUsed / 1073741824).toFixed(1)}GB / ${Math.round(stats.ramTotal / 1073741824)}GB`
                : "--"}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
