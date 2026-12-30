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
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; side: "before" | "after" } | null>(null);

  if (!ready || !tabs.length) return null;

  const closeMenu = () => setMenu(null);
  const endDrag = () => {
    setDragId(null);
    setDropAt(null);
  };
  const dropOn = (targetId: string) => {
    if (!dragId || dragId === targetId) {
      endDrag();
      return;
    }
    const rest = tabs.map((t) => t.id).filter((id) => id !== dragId);
    const pos = rest.indexOf(targetId);
    if (pos >= 0) {
      const insertAt = (dropAt?.id === targetId ? dropAt.side : "before") === "after" ? pos + 1 : pos;
      useStudio.getState().moveTab(dragId, insertAt);
    }
    endDrag();
  };

  return (
    <div className="tabstrip" role="tablist" aria-label="開いている場所">
      <div className="tabstrip-scroll">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const label = active ? view.label : tab.view.label;
          const dropClass =
            dragId && dropAt?.id === tab.id && dragId !== tab.id
              ? dropAt.side === "before"
                ? " drop-before"
                : " drop-after"
              : "";
          return (
            <div
              key={tab.id}
              className={`tab ${active ? "active" : ""} ${dragId === tab.id ? "dragging" : ""}${dropClass}`}
              role="tab"
              aria-selected={active}
              draggable
              onDragStart={(e) => {
                setDragId(tab.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-ekona-tab", tab.id);
              }}
              onDragEnd={endDrag}
              onDragOver={(e) => {
                if (!dragId || dragId === tab.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const rect = e.currentTarget.getBoundingClientRect();
                const side = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
                setDropAt({ id: tab.id, side });
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                dropOn(tab.id);
              }}
            >
              <button
                className="tab-main"
                title={`${tab.view.path || tab.view.label}（ドラッグで左右に並べ替え）`}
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
          {(() => {
            const idx = tabs.findIndex((t) => t.id === menu.tabId);
            return (
              <>
                <button
                  disabled={idx <= 0}
                  onClick={() => {
                    useStudio.getState().moveTab(menu.tabId, idx - 1);
                    closeMenu();
                  }}
                >
                  ← 左へ移動
                </button>
                <button
                  disabled={idx < 0 || idx >= tabs.length - 1}
                  onClick={() => {
                    useStudio.getState().moveTab(menu.tabId, idx + 1);
                    closeMenu();
                  }}
                >
                  右へ移動 →
                </button>
              </>
            );
          })()}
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
