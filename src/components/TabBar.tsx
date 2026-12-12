import { useState } from "react";
import { useStudio } from "../store/useStudio";
import type { ViewState } from "../lib/types";
import { Icon } from "./icons";

export function TabBar() {
  const ready = useStudio((s) => s.ready);
  const tabs = useStudio((s) => s.tabs);
  const activeTabId = useStudio((s) => s.activeTabId);
  const view = useStudio((s) => s.view);
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);

  if (!ready || !tabs.length) return null;

  const closeMenu = () => setMenu(null);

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
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
                }}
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
      {menu ? (
        <div
          className="context-menu"
          style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 1000 }}
          onMouseLeave={closeMenu}
        >
          <button
            onClick={() => {
              useStudio.getState().duplicateTab(menu.tabId);
              closeMenu();
            }}
          >
            タブを複製
          </button>
          <button
            onClick={() => {
              void useStudio.getState().newTab();
              closeMenu();
            }}
          >
            新しいタブ
          </button>
          <button
            onClick={() => {
              useStudio.getState().refreshTab(menu.tabId);
              closeMenu();
            }}
          >
            タブを更新
          </button>
          <button
            onClick={() => {
              void useStudio.getState().closeTab(menu.tabId);
              closeMenu();
            }}
          >
            タブを閉じる
          </button>
        </div>
      ) : null}
      {menu ? <div style={{ position: "fixed", inset: 0, zIndex: 999 }} onClick={closeMenu} /> : null}
    </div>
  );
}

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