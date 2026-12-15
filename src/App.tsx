import { useCallback, useEffect, useRef, useState } from "react";
import { useStudio, applyGlassVars } from "./store/useStudio";
import { Toolbar } from "./components/Toolbar";
import { TitleBar } from "./components/TitleBar";
import { TabBar } from "./components/TabBar";
import { Sidebar } from "./components/Sidebar";
import { FileArea } from "./components/FileArea";
import { AppsLauncher } from "./components/AppsLauncher";
import { StatusBar } from "./components/StatusBar";
import { AIPanel } from "./components/AIPanel";
import { ImageLightbox, PreviewPanel } from "./components/Preview";
import { SettingsModal } from "./components/SettingsModal";
import { Dialogs, Toasts } from "./components/Dialogs";
import { ProgressDock } from "./components/ProgressDock";
import { Icon } from "./components/icons";
import { clamp } from "./lib/format";
import { isDesktop } from "./lib/bridge";

export default function App() {
  const ready = useStudio((s) => s.ready);
  const settings = useStudio((s) => s.settings);
  const rightTab = useStudio((s) => s.rightTab);
  const chatBusy = useStudio((s) => s.chatBusy);
  const proposal = useStudio((s) => s.proposal);
  const view = useStudio((s) => s.view);
  const [leftW, setLeftW] = useState(settings.sidebarWidth);
  const [rightW, setRightW] = useState(settings.previewWidth);
  const [vw, setVw] = useState(() => window.innerWidth);
  const drag = useRef<"left" | "right" | null>(null);
  const autoIndexRan = useRef(false);

  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    void useStudio.getState().init();
  }, []);

  // Re-apply the liquid-glass CSS variables when the window regains focus, so the
  // glass look survives switching to another app and back.
  useEffect(() => {
    const onFocus = () => {
      try { applyGlassVars(useStudio.getState().settings); } catch { /* ignore */ }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // The liquid glass theme paints the desktop wallpaper in the page and blurs it
  // with CSS. The window keeps one opaque background, so the look does not change
  // when the window loses focus.
  useEffect(() => {
    if (!ready || !isDesktop || settings.theme !== "glass") return;
    const api = useStudio.getState().api;
    if (!api) return;
    let alive = true;
    let objectUrl: string | null = null;
    type Pos = { x: number; y: number; sw: number; sh: number };
    let imageW = 0;
    let imageH = 0;
    let lastPos: Pos | null = null;
    // Align the wallpaper to the desktop: the visible part follows the window.
    // Crop it to the screen with its own aspect ratio (Windows "Fill" style)
    // instead of stretching it to the screen size.
    const applyPos = (p: Pos) => {
      if (!alive) return;
      lastPos = p;
      const el = document.documentElement;
      let bw = p.sw;
      let bh = p.sh;
      if (imageW > 0 && imageH > 0) {
        const scale = Math.max(p.sw / imageW, p.sh / imageH);
        bw = imageW * scale;
        bh = imageH * scale;
      }
      const offX = (p.sw - bw) / 2;
      const offY = (p.sh - bh) / 2;
      el.style.setProperty("--glass-win-x", `${p.x}px`);
      el.style.setProperty("--glass-win-y", `${p.y}px`);
      el.style.setProperty("--glass-screen-w", `${p.sw}px`);
      el.style.setProperty("--glass-screen-h", `${p.sh}px`);
      el.style.setProperty("--glass-bg-w", `${bw}px`);
      el.style.setProperty("--glass-bg-h", `${bh}px`);
      el.style.setProperty("--glass-bg-x", `${60 - p.x + offX}px`);
      el.style.setProperty("--glass-bg-y", `${60 - p.y + offY}px`);
    };
    const applyWallpaper = () => {
      void api
        .wallpaper()
        .then(async (url) => {
          if (!alive || !url) return;
          // A blob URL keeps the (large) data URL out of the CSS variable.
          const next = URL.createObjectURL(await (await fetch(url)).blob());
          if (!alive) {
            URL.revokeObjectURL(next);
            return;
          }
          // Read the real image size so the backdrop is cropped, not stretched.
          const probe = new Image();
          probe.src = next;
          try {
            await probe.decode();
          } catch {
            /* no size: keep the stretch fallback */
          }
          if (!alive) {
            URL.revokeObjectURL(next);
            return;
          }
          imageW = probe.naturalWidth;
          imageH = probe.naturalHeight;
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          objectUrl = next;
          document.documentElement.style.setProperty("--glass-wallpaper", `url("${next}")`);
          if (lastPos) applyPos(lastPos);
        })
        .catch(() => {
          /* keep the CSS gradient fallback */
        });
    };
    applyWallpaper();
    // Re-read on focus, so a wallpaper change in Windows shows up without a restart.
    const onFocus = () => {
      if (alive) applyWallpaper();
    };
    window.addEventListener("focus", onFocus);
    // Ask once: the main process sends the position on ready-to-show, which can be
    // before this listener exists, and a wrong offset puts the wallpaper off screen.
    void api.winPos?.().then((p) => {
      if (p) applyPos(p);
    }).catch(() => {});
    let pending: { x: number; y: number; sw: number; sh: number } | null = null;
    let timer: number | null = null;
    const flush = () => {
      timer = null;
      if (!alive || !pending) return;
      applyPos(pending);
      pending = null;
    };
    const offPos = api.onWindowPos?.((p) => {
      if (!alive) return;
      pending = p;
      // Repainting a full-window blur on every pixel of a drag is slow, so the
      // position follows at a steady, lower rate. 30ms keeps the shift small
      // while the window is dragged.
      if (timer === null) timer = window.setTimeout(flush, 30);
    });
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      if (offPos) offPos();
      if (timer !== null) window.clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [ready, settings.theme]);

  useEffect(() => {
    setLeftW(settings.sidebarWidth);
  }, [settings.sidebarWidth]);
  useEffect(() => {
    setRightW(settings.previewWidth);
  }, [settings.previewWidth]);

  // ---- optional background index refresh on launch (only folders the user opted into)
  useEffect(() => {
    if (!ready || !isDesktop || autoIndexRan.current) return;
    const store = useStudio.getState();
    const roots = [...new Set([...store.settings.allowedRoots, ...store.workspaces.flatMap((w) => w.roots)])];
    if (!store.settings.autoIndex || !roots.length) return;
    autoIndexRan.current = true;
    store.toast("インデックスをバックグラウンドで更新しています…", "info");
    void store.api
      ?.scan(roots)
      .then(() => store.refreshTagCloud())
      .catch(() => {
        /* indexing is best-effort */
      });
  }, [ready]);

  // ---- auto-update events from the main process
  useEffect(() => {
    const api = useStudio.getState().api;
    if (!api || !isDesktop) return;
    const off = api.onUpdateStatus((s) => {
      const store = useStudio.getState();
      useStudio.setState({ updateProgress: s });
      if (s.status === "available") store.toast(`新しいバージョン ${s.version ?? ""} が見つかりました。ダウンロード中…`, "info");
      else if (s.status === "downloaded") store.toast(`更新 ${s.version ?? ""} のダウンロードが完了しました。再起動で適用されます。`, "success");
      else if (s.status === "not-available") {
        window.setTimeout(() => {
          if (useStudio.getState().updateProgress?.status === "not-available") useStudio.setState({ updateProgress: null });
        }, 3000);
      }
      else if (s.status === "error") store.toast(`更新チェックに失敗しました: ${s.message ?? ""}`, "error");
    });
    return () => off();
  }, [ready]);

  // ---- progress events from the main process
  useEffect(() => {
    const api = useStudio.getState().api;
    if (!api) return;
    const offIndex = api.onIndexProgress((p) => {
      // The main process closes a scan with one { done: true } message. Keeping it left the
      // status bar spinning "インデックス 0件" forever after the first launch scan.
      const done = Boolean((p as unknown as { done?: boolean })?.done);
      useStudio.setState({ scanProgress: done ? null : p });
    });
    const offAi = api.onAiProgress((p) => useStudio.setState({ aiProgress: p, aiAnalyzing: p.file ? `解析中… ${(p.index ?? 0) + 1}/${p.total ?? 0}` : null }));
    const offOp = api.onOpProgress((p) => {
      if (p.finished) {
        const finishedAt = Date.now();
        useStudio.setState({
          opProgress: { kind: p.kind, label: p.label ?? "", done: p.total, total: p.total, finished: true, finishedAt },
        });
        // Keep the "done" card for a moment, then hide it — unless a new one started.
        window.setTimeout(() => {
          if (useStudio.getState().opProgress?.finishedAt === finishedAt) useStudio.setState({ opProgress: null });
        }, 2600);
      } else {
        useStudio.setState({
          opProgress: { kind: p.kind, label: p.label ?? "", done: p.done, total: p.total, current: p.current },
        });
      }
    });
    return () => {
      offIndex();
      offAi();
      offOp();
    };
  }, [ready, settings.providerOrder]);

  // ---- panel resizing
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!drag.current) return;
      if (drag.current === "left") setLeftW(clamp(e.clientX, 180, 420));
      else setRightW(clamp(window.innerWidth - e.clientX, 260, 720));
    };
    const onUp = () => {
      if (!drag.current) return;
      const side = drag.current;
      drag.current = null;
      const store = useStudio.getState();
      if (side === "left") void store.patchSettings({ sidebarWidth: leftW });
      else void store.patchSettings({ previewWidth: rightW });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [leftW, rightW]);

  // ---- global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const store = useStudio.getState();
      const target = e.target as HTMLElement | null;
      const typing =
        !!target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === "f") {
        e.preventDefault();
        window.dispatchEvent(new Event("studio:focus-search"));
        return;
      }
      if (mod && e.shiftKey && key === "a") {
        e.preventDefault();
        void store.analyzeFiles();
        return;
      }
      if (mod && e.shiftKey && key === "j") {
        e.preventDefault();
        store.setRightTab(store.rightTab === "chat" ? "preview" : "chat");
        void store.patchSettings({ previewOpen: true });
        return;
      }
      if (mod && key === "t") {
        e.preventDefault();
        void store.newTab();
        return;
      }
      if (mod && key === "w") {
        e.preventDefault();
        if (store.activeTabId) void store.closeTab(store.activeTabId);
        return;
      }
      if (mod && key === "tab") {
        e.preventDefault();
        const tabs = store.tabs;
        if (tabs.length > 1) {
          const i = tabs.findIndex((t) => t.id === store.activeTabId);
          const next = tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
          if (next) store.switchTab(next.id);
        }
        return;
      }
      if (typing) return;

      if (mod && key === "a") {
        e.preventDefault();
        store.selectAll();
        return;
      }
      if (mod && key === "c") {
        store.copySelection(false);
        return;
      }
      if (mod && key === "x") {
        store.copySelection(true);
        return;
      }
      if (mod && key === "v") {
        e.preventDefault();
        // Paste always targets the folder on screen — never an arbitrary tile.
        const dir = store.view.kind === "folder" ? store.view.path : undefined;
        if (dir) void store.paste(dir);
        else store.toast("フォルダを開いてから貼り付けてください", "info");
        return;
      }
      if (mod && key === "z") {
        e.preventDefault();
        const target2 = store.operations.find((op) => !op.undone && op.undo?.steps?.length);
        if (e.shiftKey) {
          const undone = store.operations.find((op) => op.undone && op.undo?.steps?.length);
          if (undone) void store.redoOperation(undone.id);
          else store.toast("やり直せる操作がありません", "info");
        } else if (target2) {
          void store.undoOperation(target2.id);
        } else {
          store.toast("元に戻せる操作がありません", "info");
        }
        return;
      }
      if (e.key === "Delete") {
        e.preventDefault();
        void store.deleteSelection();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        const sel = store.selection[store.selection.length - 1];
        if (sel) store.setRenameTarget(sel);
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        void store.reload();
        return;
      }
      if (e.key === " " || e.key === "Spacebar") {
        const sel = store.selection[store.selection.length - 1];
        const entry = store.listing.entries.find((x) => x.path === sel);
        if (entry && !entry.isDir && entry.kind === "image") {
          e.preventDefault();
          store.setLightbox(entry.path);
        } else if (entry) {
          e.preventDefault();
          store.setRightTab("preview");
          void store.patchSettings({ previewOpen: true });
        }
        return;
      }
      if (e.key === "Enter") {
        const sel = store.selection[store.selection.length - 1];
        const entry = store.listing.entries.find((x) => x.path === sel);
        if (entry) {
          e.preventDefault();
          if (entry.isDir) void store.openFolder(entry.path);
          else void store.api?.openPath(entry.path);
        }
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (e.altKey) {
          e.preventDefault();
          if (e.key === "ArrowLeft") void store.back();
          else void store.forward();
          return;
        }
        const entries = store.listing.entries;
        if (!entries.length) return;
        e.preventDefault();
        const current = store.selection[store.selection.length - 1];
        const idx = Math.max(0, entries.findIndex((x) => x.path === current));
        const nextIdx = e.key === "ArrowRight" ? Math.min(entries.length - 1, idx + 1) : Math.max(0, idx - 1);
        const next = entries[nextIdx];
        if (next) {
          store.select(next.path);
          document.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const entries = store.listing.entries;
        if (!entries.length) return;
        e.preventDefault();
        const current = store.selection[store.selection.length - 1];
        const idx = Math.max(0, entries.findIndex((x) => x.path === current));
        const step = store.settings.viewMode === "grid" ? Math.max(1, Math.round(4)) : 1;
        const nextIdx = clamp(e.key === "ArrowDown" ? idx + step : idx - step, 0, entries.length - 1);
        const next = entries[nextIdx];
        if (next) store.select(next.path);
        return;
      }
      if (e.key === "Escape") {
        store.clearSelection();
        store.setLightbox(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const startDrag = useCallback((side: "left" | "right") => (e: React.MouseEvent) => {
    e.preventDefault();
    drag.current = side;
  }, []);

  // Keep the file area usable on narrow windows: panels shrink before the center does.
  const showRight = settings.previewOpen && vw >= 900;
  const effLeft = Math.min(leftW, Math.max(180, Math.round(vw * 0.3)));
  const effRight = Math.min(rightW, Math.max(280, vw - effLeft - 340));

  if (!ready) {
    return (
      <div className="splash">
        <div className="brand-mark big">AI</div>
        <h1>AI File Studio</h1>
        <p className="muted">ファイルインデックスを読み込んでいます…</p>
        <span className="spinner" />
      </div>
    );
  }

  return (
    <div
      className="app"
      style={isDesktop ? { gridTemplateRows: "34px 32px 48px minmax(0, 1fr) 30px" } : undefined}
    >
      <TitleBar />
      <TabBar />
      <Toolbar />
      <div
        className={`workspace ${showRight ? "" : "no-preview"}`}
        style={{
          gridTemplateColumns: `${effLeft}px 5px minmax(0, 1fr)${showRight ? ` 5px ${effRight}px` : ""}`,
        }}
      >
        <Sidebar />
        <div className="splitter" onMouseDown={startDrag("left")} title="ドラッグで幅を変更" />
        <main className="center">
          {view.kind === "apps" ? <AppsLauncher /> : <FileArea />}
        </main>
        {showRight ? (
          <>
            <div className="splitter" onMouseDown={startDrag("right")} title="ドラッグで幅を変更" />
            <section className="right-panel">
              <div className="panel-bar">
                <div className="panel-switch" role="tablist" aria-label="右パネル">
                  <button
                    role="tab"
                    aria-selected={rightTab === "preview"}
                    className={rightTab === "preview" ? "active" : ""}
                    onClick={() => useStudio.getState().setRightTab("preview")}
                  >
                    <Icon name="eye" size={13} /> プレビュー
                  </button>
                  <button
                    role="tab"
                    aria-selected={rightTab === "chat"}
                    className={rightTab === "chat" ? "active" : ""}
                    onClick={() => useStudio.getState().setRightTab("chat")}
                  >
                    <Icon name="sparkles" size={13} /> AI
                    {chatBusy ? <span className="spinner tiny" /> : null}
                    {proposal ? <span className="tab-dot" /> : null}
                  </button>
                </div>
                <button
                  className="panel-collapse"
                  title="パネルをたたむ"
                  aria-label="パネルをたたむ"
                  onClick={() => void useStudio.getState().patchSettings({ previewOpen: false })}
                >
                  <Icon name="collapse" size={13} />
                </button>
              </div>
              <div className="right-body">{rightTab === "preview" ? <PreviewPanel /> : <AIPanel />}</div>
            </section>
          </>
        ) : (
          <button
            className="preview-reopen"
            title="プレビュー / AIパネルを開く"
            onClick={() => void useStudio.getState().patchSettings({ previewOpen: true })}
          >
            <Icon name="chevron" size={14} className="flip" />
          </button>
        )}
      </div>
      <StatusBar />
      <SettingsModal />
      <Dialogs />
      <Toasts />
      <ProgressDock />
      <ImageLightbox />
    </div>
  );
}
