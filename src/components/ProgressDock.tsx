import { useStudio } from "../store/useStudio";
import { shortPath } from "../lib/format";
import { Icon } from "./icons";

const pct = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0);

/** Floating cards above the status bar: update download and file operations. */
export function ProgressDock() {
  const op = useStudio((s) => s.opProgress);
  const update = useStudio((s) => s.updateProgress);

  const updateVisible =
    update && ["checking", "available", "downloading", "downloaded", "not-available"].includes(update.status);
  if (!op && !updateVisible) return null;

  return (
    <div className="progress-dock" aria-live="polite">
      {update && updateVisible ? (
        <div className="progress-card">
          <div className="progress-head">
            <Icon name="refresh" size={13} />
            <span className="progress-title">
              {update.status === "checking"
                ? "更新を確認しています…"
                : update.status === "available"
                  ? `更新 ${update.version ?? ""} を準備しています…`
                  : update.status === "downloaded"
                    ? `更新 ${update.version ?? ""} の準備ができました`
                    : update.status === "not-available"
                      ? "最新バージョンです"
                      : `更新 ${update.version ?? ""} をダウンロード中`}
            </span>
            {update.status === "downloading" ? (
              <span className="progress-value">{update.percent ?? 0}%</span>
            ) : null}
          </div>
          <div className={`progress-track ${update.status === "downloading" || update.status === "downloaded" ? "" : "indeterminate"}`}>
            <span
              className="progress-fill"
              style={{
                width:
                  update.status === "downloaded"
                    ? "100%"
                    : update.status === "downloading"
                      ? `${update.percent ?? 0}%`
                      : undefined,
              }}
            />
          </div>
          <div className="progress-sub">
            {update.status === "downloaded" ? "再起動すると適用されます" : "アプリを閉じても続きます"}
          </div>
          {update.status === "downloaded" ? (
            <div className="progress-actions" style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button
                className="btn primary small"
                onClick={() => void useStudio.getState().api?.installUpdate()}
              >
                今すぐ再起動
              </button>
              <button
                className="btn ghost small"
                onClick={() => useStudio.setState({ updateProgress: null })}
              >
                後で
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {op ? (
        <div className={`progress-card ${op.finished ? "done" : ""}`}>
          <div className="progress-head">
            <Icon name={op.kind === "trash" || op.kind === "delete" ? "trash" : "copy"} size={13} />
            <span className="progress-title">
              {op.finished ? `${op.label}が完了しました` : `${op.label}中…`}
            </span>
            <span className="progress-value">
              {Math.min(op.done + (op.finished ? 0 : 1), op.total) || 0} / {op.total || 0}
            </span>
          </div>
          <div className="progress-track">
            <span
              className="progress-fill"
              style={{ width: `${op.finished ? 100 : pct(op.done, op.total)}%` }}
            />
          </div>
          <div className="progress-sub">
            {op.finished ? "完了" : op.current ? shortPath(op.current) : "準備しています…"}
          </div>
        </div>
      ) : null}
    </div>
  );
}
