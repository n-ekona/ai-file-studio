import { useCallback, useEffect, useRef, useState } from "react";
import { useStudio, applyGlassVars } from "./store/useStudio";
import { Toolbar } from "./components/Toolbar";
import { TitleBar } from "./components/TitleBar";
import { TabBar } from "./components/TabBar";
import { Sidebar } from "./components/Sidebar";
import { FileArea } from "./components/FileArea";
import { AppsLauncher } from "./components/AppsLauncher";
import { CalendarView } from "./components/CalendarView";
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

  // Liquid glass: while the window has focus, Windows acrylic blurs the real desktop
  // (other windows too) behind the window. Windows turns acrylic off when the window
  // loses focus, so the page then shows a blurred screen capture of what is behind it.
  // The capture is retaken on blur and kept fresh while focused.
  useEffect(() => {
    if (!ready || !isDesktop || settings.theme !== "glass") return;
    const api = useStudio.getState().api;
    if (!api) return;
    let alive = true;
    let objectUrl: string | null = null;
    let lastShot: string | null = null;
    let shotLoaded = false;
    // Display geometry of the current capture, so the backdrop can follow the window
    // on every move event without waiting for a new capture.
    let shotGeom: { dx: number; dy: number; dw: number; dh: number; scale: number } | null = null;
    let timer: number | null = null;
    let refreshTimer: number | null = null;
    let moveTimer: number | null = null;
    let moving = false;
    let pendingPos: { wx: number; wy: number } | null = null;
    let posRaf = 0;
    const root = document.documentElement;
    const setFocus = (focused: boolean) => root.setAttribute("data-win-focus", focused ? "true" : "false");
    setFocus(document.hasFocus());
    // The blurred backdrop gets its own GPU layer. Sliding the window only changes
    // this layer's transform, so the page is not repainted or re-blurred while dragging.
    // (Setting CSS variables on :root per move recalculated the whole page style.)
    const backdrop = document.createElement("div");
    backdrop.className = "glass-backdrop";
    backdrop.setAttribute("aria-hidden", "true");
    const shotEl = document.createElement("div");
    shotEl.className = "glass-shot";
    backdrop.appendChild(shotEl);
    document.body.appendChild(backdrop);
    const applyPos = () => {
      posRaf = 0;
      if (!shotGeom || !pendingPos) return;
      const scale = shotGeom.scale || 1;
      const x = 60 + (shotGeom.dx - pendingPos.wx) / scale;
      const y = 60 + (shotGeom.dy - pendingPos.wy) / scale;
      shotEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      pendingPos = null;
    };
    const placeShot = (g: { wx: number; wy: number }) => {
      if (!shotGeom) return;
      pendingPos = g;
      // Several move events can arrive per display frame: apply only the latest one.
      if (!posRaf) posRaf = requestAnimationFrame(applyPos);
    };
    const captureBackdrop = async () => {
      try {
        const shot = await api.captureGlass?.();
        if (!alive || !shot) return;
        // Skip identical captures so the backdrop does not blink when nothing changed.
        if (lastShot === shot.data) {
          shotLoaded = true;
          return;
        }
        const next = URL.createObjectURL(await (await fetch(shot.data)).blob());
        // Decode the new image before swapping it in, so the old backdrop stays
        // visible until the new one can paint (no gap = no blink).
        try {
          const img = new Image();
          img.src = next;
          await img.decode();
        } catch {
          /* decode is best-effort; the browser still loads the image */
        }
        if (!alive) {
          URL.revokeObjectURL(next);
          return;
        }
        lastShot = shot.data;
        shotLoaded = true;
        const prev = objectUrl;
        objectUrl = next;
        shotGeom = { dx: shot.dx, dy: shot.dy, dw: shot.dw, dh: shot.dh, scale: shot.scale || 1 };
        const scale = shotGeom.scale || 1;
        shotEl.style.width = `${shotGeom.dw / scale}px`;
        shotEl.style.height = `${shotGeom.dh / scale}px`;
        shotEl.style.backgroundImage = `url("${next}")`;
        // The capture was taken at this window position, so start from there.
        placeShot({ wx: shot.wx, wy: shot.wy });
        // Revoke the previous blob only after the new image is in place, to avoid a flash.
        if (prev) window.setTimeout(() => URL.revokeObjectURL(prev), 500);
      } catch {
        /* keep the previous backdrop or the CSS gradient */
      }
    };
    // Keep the capture fresh while the window is visible. The capture is the only
    // backdrop when Windows drops acrylic (unfocused, transparency effects off,
    // battery saver), so retry quickly until the first shot arrives and refresh
    // periodically after that. Unchanged shots are skipped, so this does not blink.
    const scheduleRefresh = (delay: number) => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (!alive) return;
        if (document.hidden || moving) {
          scheduleRefresh(300);
          return;
        }
        void captureBackdrop().then(() => {
          if (alive) scheduleRefresh(shotLoaded ? 4000 : 1500);
        });
      }, delay);
    };
    void captureBackdrop().then(() => {
      if (alive) scheduleRefresh(shotLoaded ? 4000 : 1500);
    });
    const onVisible = () => {
      if (!alive || document.hidden) return;
      // Coming back from the tray / lock screen: take a fresh capture right away.
      void captureBackdrop();
    };
    document.addEventListener("visibilitychange", onVisible);
    // Moving or resizing the window changes which slice of the screen is behind it.
    // The capture slides with the window (transform only) and is retaken once the
    // window stops moving; a screen capture in the middle of a drag made it stutter.
    const offPos = api.onWindowPos?.((g) => {
      if (!alive || !g) return;
      placeShot(g);
      moving = true;
      if (moveTimer !== null) window.clearTimeout(moveTimer);
      moveTimer = window.setTimeout(() => {
        moveTimer = null;
        moving = false;
        if (alive) void captureBackdrop();
      }, 300);
    });
    const onFocus = () => {
      if (!alive) return;
      setFocus(true);
      // Re-capture on focus too: the desktop behind the window may have changed.
      void captureBackdrop();
    };
    const onBlur = () => {
      if (!alive) return;
      setFocus(false);
      // Let the window that got focus draw first, then take a fresh capture.
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (alive) void captureBackdrop();
      }, 140);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisible);
      root.removeAttribute("data-win-focus");
      backdrop.remove();
      if (posRaf) cancelAnimationFrame(posRaf);
      if (offPos) offPos();
      if (moveTimer !== null) window.clearTimeout(moveTimer);
      if (timer !== null) window.clearTimeout(timer);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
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
      else if (s.status === "downloaded") {
        store.toast(`更新 ${s.version ?? ""} のダウンロードが完了しました。再起動で適用されます。`, "success");
        store.notifyDesktop("アップデートの準備ができました", `v${s.version ?? ""} を再起動で適用します`);
      }
      else if (s.status === "not-available") {
        window.setTimeout(() => {
          if (useStudio.getState().updateProgress?.status === "not-available") useStudio.setState({ updateProgress: null });
        }, 3000);
      }
      else if (s.status === "error") {
        store.toast(`更新チェックに失敗しました: ${s.message ?? ""}`, "error");
        store.notifyDesktop("アップデートに失敗しました", s.message || "更新の確認またはダウンロードに失敗しました");
      }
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
        // Preview is already open on a video/audio/MIDI: Space toggles playback.
        if (
          entry &&
          !entry.isDir &&
          (entry.kind === "video" || entry.kind === "audio") &&
          store.settings.previewOpen &&
          store.rightTab === "preview"
        ) {
          e.preventDefault();
          window.dispatchEvent(new Event("studio:preview-play-pause"));
          return;
        }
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
  const showLeft = settings.sidebarOpen !== false;
  const showRight = settings.previewOpen && vw >= 900;
  const effLeft = Math.min(leftW, Math.max(180, Math.round(vw * 0.3)));
  const effRight = Math.min(rightW, Math.max(280, vw - (showLeft ? effLeft : 0) - 340));

  if (!ready) {
    return (
      <div className="splash">
        <div className="brand-mark big">E</div>
        <h1>Ekona</h1>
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
          gridTemplateColumns: `${showLeft ? effLeft : 0}px ${showLeft ? 5 : 0}px minmax(0, 1fr)${
            showRight ? ` 5px ${effRight}px` : ""
          }`,
        }}
      >
        {showLeft ? (
          <>
            <Sidebar />
            <div className="splitter" onMouseDown={startDrag("left")} title="ドラッグで幅を変更" />
          </>
        ) : (
          <>
            <div className="sidebar-collapsed" style={{ gridColumn: "1 / span 2" }} />
            <button
              className="sidebar-reopen"
              title="サイドバーを開く"
              aria-label="サイドバーを開く"
              onClick={() => void useStudio.getState().patchSettings({ sidebarOpen: true })}
            >
              <Icon name="chevron" size={14} />
            </button>
          </>
        )}
        <main className="center">
          {view.kind === "apps" ? <AppsLauncher /> : view.kind === "calendar" ? <CalendarView /> : <FileArea />}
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
