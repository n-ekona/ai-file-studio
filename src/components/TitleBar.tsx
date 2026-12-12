import { useEffect, useState } from "react";
import { useStudio } from "../store/useStudio";
import { Icon } from "./icons";
import { isDesktop } from "../lib/bridge";

/**
 * Custom window chrome. The window is frameless, so this strip owns dragging and
 * the minimize/maximize/close actions — no stock Windows title bar, no tab strip
 * with default close buttons.
 */
export function TitleBar() {
  const view = useStudio((s) => s.view);
  const total = useStudio((s) => s.listing.total);
  const boot = useStudio((s) => s.boot);
  const api = useStudio((s) => s.api);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isDesktop) return;
    let alive = true;
    window.api
      ?.winState()
      .then((s) => {
        if (alive) setMaximized(s.maximized);
      })
      .catch(() => {});
    const off = window.api?.onWinState((s) => setMaximized(s.maximized));
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  if (!isDesktop) return null;

  const stop = (fn?: () => unknown) => (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      void fn?.();
    } catch {
      /* window action is best-effort */
    }
  };

  return (
    <header className="titlebar" onDoubleClick={() => void window.api?.winToggleMaximize()}>
      <div className="tb-brand">
        <span className="brand-mark mini" title={`${view.label} · AI File Studio`}>
          {boot?.iconPath && api ? (
            <img src={api.fileUrl(boot.iconPath)} alt="" width={13} height={13} style={{ display: "block" }} />
          ) : (
            <Icon name="folder" size={13} />
          )}
        </span>
        <span className="tb-word">AI File Studio</span>
        <span className="tb-dot" />
        <span className="tb-loc" title={view.path || view.label}>
          {view.label}
        </span>
        {total ? <span className="tb-count">{total.toLocaleString("ja-JP")}</span> : null}
      </div>
      <div className="tb-drag" />
      <div className="win-controls">
        <button
          className="win-btn"
          title="最小化"
          aria-label="最小化"
          onClick={stop(() => window.api?.winMinimize())}
        >
          <Icon name="minimize" size={13} />
        </button>
        <button
          className="win-btn"
          title={maximized ? "元のサイズに戻す" : "最大化"}
          aria-label={maximized ? "元のサイズに戻す" : "最大化"}
          onClick={stop(() => window.api?.winToggleMaximize())}
        >
          <Icon name={maximized ? "restore" : "maximize"} size={12} />
        </button>
        <button
          className="win-btn close"
          title="閉じる"
          aria-label="閉じる"
          onClick={stop(() => window.api?.winClose())}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
    </header>
  );
}
