import { useStudio } from "../store/useStudio";
import type { ViewState } from "../lib/types";
import { Icon } from "./icons";

export function tabIcon(view: ViewState): string {
  switch (view.kind) {
    case "workspace": return "star";
    case "smart": return "search";
    case "tag": return "tag";
    case "duplicates": return "copy";
    case "search": return "search";
    case "virtual": return "layers";
    default: return "folder";
  }
}

export function TabBar() {
  const ready = useStudio((s) => s.ready);
  const tabs = useStudio((s) => s.tabs);
  const activeTabId = useStudio((s) => s.activeTabId);
  const view = useStudio((s) => s.view);

  if (!ready || !tabs.length) return null;

  return (
    <div className="tabstrip" role="tablist" aria-label="開いている場所">
      <div className="tabstrip-scroll">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const label = active ? view.label : tab.view.label;
          return (
            <div key={tab.id} className={`tab ${active ? "active" : ""}`} role="tab" aria-selected={active}>
              <button
                className="tab-main"
                title={tab.view.path || tab.view.label}
                onClick={() => useStudio.getState().switchTab(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) void useStudio.getState().closeTab(tab.id);
                }}
              >
                <Icon name={tabIcon(tab.view)} size={12} />
                <span className="tab-label">{label}</span>
              </button>
              <button
                className="tab-close"
                title="タブを閉じる (Ctrl+W)"
                aria-label="タブを閉じる"
                onClick={(e) => {
                  e.stopPropagation();
                  void useStudio.getState().closeTab(tab.id);
                }}
              >
                <Icon name="x" size={10} />
              </button>
            </div>
          );
        })}
        <button
          className="tab-new"
          title="新しいタブ (Ctrl+T)"
          aria-label="新しいタブ"
          onClick={() => void useStudio.getState().newTab()}
        >
          <Icon name="plus" size={13} />
        </button>
      </div>
    </div>
  );
}
