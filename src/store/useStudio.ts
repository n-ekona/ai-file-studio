import { create } from "zustand";
import type { StudioApi } from "../lib/bridge";
import { getApi, isDesktop } from "../lib/bridge";
import type {
  AiProgress, AppEntry, AppFolder, AppSettings, BootstrapData, ChatMessage, FileEntry, FileTag, OperationRecord,
  OrganizeOperation, Proposal, ProviderConfig, ScanProgress, SearchQuery, SmartView, ViewState, Workspace,
  VirtualFolder,
} from "../lib/types";
import { basename, dirname } from "../lib/format";
import { captureFrames } from "../lib/media";

export type ModalKind = "settings" | "ops" | "onboarding" | "duplicates" | "workspace" | "smart" | "changelog" | null;

export interface Toast {
  id: string;
  kind: "info" | "success" | "error";
  text: string;
}

/** What the in-app confirmation dialog shows. */
export interface ConfirmOptions {
  title: string;
  message?: string;
  items?: string[];
  note?: string;
  confirmLabel?: string;
  danger?: boolean;
}

/** A running file operation (move, copy, trash, delete). */
export interface OpProgressState {
  kind: string;
  label: string;
  done: number;
  total: number;
  current?: string;
  finished?: boolean;
  finishedAt?: number;
}

/** Last update-check / download state from the main process. */
export interface UpdateProgressState {
  status: string;
  version?: string;
  percent?: number;
  message?: string;
}

let confirmResolve: ((ok: boolean) => void) | null = null;

interface ListingState {
  entries: FileEntry[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
}

interface StudioState {
  ready: boolean;
  api: StudioApi | null;
  boot: BootstrapData | null;
  view: ViewState;
  history: ViewState[];
  historyIndex: number;
  listing: ListingState;
  selection: string[];
  clipboard: { paths: string[]; cut: boolean };
  lastClicked: string | null;
  apps: AppEntry[];
  appFolders: AppFolder[];
  appsLoading: boolean;
  appsScannedAt: number;
  appsSort: "name" | "date" | "dir";
  appsOrder: "asc" | "desc";
  tags: Record<string, FileTag[]>;
  tagCloud: { tag: string; count: number; ai: number }[];
  workspaces: Workspace[];
  smartViews: SmartView[];
  providers: ProviderConfig[];
  presets: BootstrapData["presets"];
  settings: AppSettings;
  operations: OperationRecord[];
  modal: ModalKind;
  editingWorkspace: Workspace | null;
  toasts: Toast[];
  chat: ChatMessage[];
  chatBusy: boolean;
  proposal: Proposal | null;
  proposalBusy: boolean;
  aiProgress: AiProgress | null;
  aiAnalyzing: string | null;
  scanProgress: ScanProgress | null;
  duplicateGroups: { hash: string; size: number; paths: string[]; count: number }[] | null;
  duplicateBusy: boolean;
  rightTab: "preview" | "chat";
  lightboxPath: string | null;
  renameTarget: string | null;
  paletteOpen: boolean;
  virtualFolders: Record<string, VirtualFolder[]>;
  virtualFilter: VirtualFolder | null;
  tabs: TabState[];
  activeTabId: string;
  /** Bumped by a manual reload so thumbnails are rebuilt instead of reused. */
  thumbEpoch: number;
  /** In-app replacement for window.confirm (file deletes and similar). */
  confirm: ConfirmOptions | null;
  opProgress: OpProgressState | null;
  updateProgress: UpdateProgressState | null;
  /** Tab selected when the settings modal opens. */
  settingsTab: string;

  askConfirm(options: ConfirmOptions): Promise<boolean>;
  answerConfirm(ok: boolean): void;

  init(): Promise<void>;
  navigate(view: ViewState, opts?: { push?: boolean }): Promise<void>;
  openFolder(path: string): Promise<void>;
  openWorkspace(id: string): Promise<void>;
  openSmartView(id: string): Promise<void>;
  openApps(): Promise<void>;
  openCalendar(): Promise<void>;
  notifyDesktop(title: string, body?: string): void;
  loadApps(force?: boolean): Promise<void>;
  setAppsSort(sort: "name" | "date" | "dir"): void;
  launchApp(path: string): Promise<void>;
  runElevated(path: string): Promise<void>;
  addAppsFromFolders(paths: string[]): Promise<void>;
  addApps(paths: string[]): Promise<void>;
  createShortcuts(paths: string[]): Promise<void>;
  removeApp(path: string): Promise<void>;
  moveAppToFolder(path: string, folderId: string | null): Promise<void>;
  removeApps(paths: string[]): Promise<void>;
  createAppFolder(name: string): Promise<void>;
  renameAppFolder(id: string, name: string): Promise<void>;
  deleteAppFolder(id: string): Promise<void>;
  saveAppFolders(folders: AppFolder[]): Promise<void>;
  openTag(tag: string): Promise<void>;
  openQuery(query: SearchQuery, label: string): Promise<void>;
  openPaths(paths: string[], label: string, query?: SearchQuery): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  up(): Promise<void>;
  reload(): Promise<void>;
  loadMore(): Promise<void>;
  sortBy(sort: string): Promise<void>;
  setSort(sort: string, order: "asc" | "desc"): Promise<void>;
  extractArchives(paths: string[]): Promise<void>;
  newTab(view?: ViewState): Promise<void>;
  closeTab(id: string): Promise<void>;
  switchTab(id: string): void;
  duplicateTab(id: string): void;
  refreshTab(id: string): void;
  /** Move a tab to `toIndex` (index in the list after the tab is removed). */
  moveTab(id: string, toIndex: number): void;

  select(path: string, mode?: { ctrl?: boolean; shift?: boolean }): void;
  togglePin(path: string): Promise<void>;
  openPinned(path: string): Promise<void>;
  copyPath(text: string): Promise<void>;
  selectAll(): void;
  clearSelection(): void;
  setLastClicked(path: string | null): void;

  patchSettings(patch: Partial<AppSettings>): Promise<void>;
  toggleTheme(): Promise<void>;
  toggleGlass(): Promise<void>;

  toast(text: string, kind?: Toast["kind"]): void;
  dismissToast(id: string): void;
  setModal(modal: ModalKind): void;
  setRightTab(tab: "preview" | "chat"): void;
  setLightbox(path: string | null): void;
  setRenameTarget(path: string | null): void;

  refreshTags(paths?: string[]): Promise<void>;
  addTag(tag: string, paths?: string[]): Promise<void>;
  removeTag(tag: string, path: string): Promise<void>;
  refreshTagCloud(): Promise<void>;
  refreshProviders(): Promise<void>;
  refreshOperations(): Promise<void>;

  createFolder(): Promise<void>;
  renamePath(path: string, newName: string): Promise<void>;
  deleteSelection(): Promise<void>;
  copySelection(cut?: boolean): void;
  paste(destDir: string): Promise<void>;
  movePaths(
    paths: string[],
    destDir: string,
    mode: "move" | "copy",
  ): Promise<{ ok: boolean; src: string; dest?: string; skipped?: string }[]>;

  saveWorkspace(ws: Workspace): Promise<void>;
  deleteWorkspace(id: string): Promise<void>;
  moveWorkspace(id: string, direction: -1 | 1): Promise<void>;
  movePin(path: string, direction: -1 | 1): Promise<void>;
  saveSmartView(view: SmartView): Promise<void>;
  scanIndex(): Promise<void>;
  undoOperation(id: string): Promise<void>;
  redoOperation(id: string): Promise<void>;
  findDuplicates(): Promise<void>;

  sendChat(text: string): Promise<void>;
  /** Run the file operations the AI queued in a chat reply (after the user approves). */
  executeChatActions(messageId: string): Promise<void>;
  dismissChatActions(messageId: string): void;
  undoChatAction(messageId: string): Promise<void>;
  clearChat(): void;
  analyzeFiles(paths?: string[]): Promise<void>;
  proposeOrganization(instruction?: string): Promise<void>;
  executeProposal(operations: OrganizeOperation[]): Promise<void>;
  dismissProposal(): void;
  addProvider(presetId: string): Promise<void>;
  nextId(prefix: string): string;
}

const uid = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  glassBlur: 36,
  glassBrightness: 90,
  glassShine: 34,
  glassClear: 0,
  thumbSize: 168,
  viewMode: "grid",
  sort: "name",
  order: "asc",
  sidebarWidth: 248,
  sidebarOpen: true,
  previewWidth: 400,
  previewOpen: true,
  allowedRoots: [],
  excludedRoots: [],
  privacyNoticeAccepted: false,
  autoIndex: true,
  scanLimit: 200000,
  showHidden: false,
  accentKind: "all",
  pinnedPaths: [],
  onboarded: false,
  providerOrder: [],
  thumbCacheDir: "",
  lanEnabled: false,
  lanPort: 47831,
  lanToken: "",
  notifications: true,
  openNotifications: true,
  listRowWidth: 0,
};

const emptyListing: ListingState = { entries: [], total: 0, hasMore: false, loading: false, error: null };
let navToken = 0;
const PAGE_SIZE = 400;

/**
 * Network drives / NAS places have no Recycle Bin, so the trash step fails there.
 * Offer the same explicit permanent-delete confirmation the manual delete uses and
 * return how many items were deleted.
 */
async function offerPermanentDelete(
  results: { ok: boolean; path?: string; error?: string; noTrash?: boolean }[],
): Promise<number> {
  const api = useStudio.getState().api;
  const failed = results.filter((r): r is { ok: boolean; path: string; noTrash?: boolean } => !r.ok && !!r.noTrash && !!r.path);
  if (!api || !failed.length) return 0;
  const ok = await useStudio.getState().askConfirm({
    title: "完全に削除しますか？",
    message: `${failed.length}件はゴミ箱へ移動できませんでした（ネットワークドライブなど、ゴミ箱が使えない場所です）。`,
    items: failed.map((f) => basename(f.path)),
    note: "この操作は元に戻せません。",
    confirmLabel: "完全に削除",
    danger: true,
  });
  if (!ok) return 0;
  const deleted = await api.deletePaths(failed.map((f) => f.path));
  const count = deleted.filter((d) => d.ok).length;
  useStudio.getState().toast(`${count}件を完全に削除しました`, count === deleted.length ? "success" : "error");
  const fail = deleted.find((d) => !d.ok);
  if (fail) useStudio.getState().toast(fail.error || "削除できませんでした", "error");
  return count;
}

/** 1つのタブ。ビュー・履歴・一覧・選択を自分で持つので、切替は即座に復元できる。 */
export interface TabState {
  id: string;
  view: ViewState;
  history: ViewState[];
  historyIndex: number;
  listing: ListingState;
  selection: string[];
  lastClicked: string | null;
  loaded: boolean;
  /** Per-tab display settings, so each tab keeps its own view mode and thumbnail size. */
  viewMode: AppSettings["viewMode"];
  thumbSize: number;
}

type TabLook = Pick<TabState, "viewMode" | "thumbSize">;

const DEFAULT_LOOK: TabLook = { viewMode: "grid", thumbSize: 168 };

const makeTab = (view: ViewState, look?: Partial<TabLook>): TabState => ({
  id: `tab_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
  view,
  history: [view],
  historyIndex: 0,
  listing: emptyListing,
  selection: [],
  lastClicked: null,
  loaded: false,
  viewMode: look?.viewMode ?? DEFAULT_LOOK.viewMode,
  thumbSize: look?.thumbSize ?? DEFAULT_LOOK.thumbSize,
});

/** 離れる前・更新後に、今の状態をアクティブタブへ書き戻す。 */
const commitTabs = (s: StudioState, loaded?: boolean): TabState[] =>
  s.tabs.map((t) =>
    t.id === s.activeTabId
      ? {
          ...t,
          view: s.view,
          history: s.history,
          historyIndex: s.historyIndex,
          listing: s.listing,
          selection: s.selection,
          lastClicked: s.lastClicked,
          loaded: loaded ?? t.loaded,
          viewMode: s.settings.viewMode,
          thumbSize: s.settings.thumbSize,
        }
      : t,
  );

async function fetchView(state: StudioState, api: StudioApi, view: ViewState, offset: number, settings: AppSettings) {
  if (view.paths) {
    const all = await api.stat(view.paths);
    const sorted = [...all].sort((a, b) => a.name.localeCompare(b.name, "ja"));
    return {
      entries: sorted.slice(offset, offset + PAGE_SIZE),
      total: sorted.length,
      hasMore: offset + PAGE_SIZE < sorted.length,
    };
  }
  // Duplicate sets are browsed like a normal folder: every copy is selectable and can be
  // trashed in bulk. Groups stay adjacent and carry their group number.
  if (view.kind === "duplicates") {
    const groups = state.duplicateGroups || [];
    const paths: string[] = [];
    const groupOf = new Map<string, number>();
    groups.forEach((g, i) => {
      for (const p of g.paths) {
        if (groupOf.has(p)) continue;
        groupOf.set(p, i + 1);
        paths.push(p);
      }
    });
    if (!paths.length) return { entries: [], total: 0, hasMore: false };
    const stats = await api.stat(paths);
    const entries = stats.map((e) => ({ ...e, dupGroup: groupOf.get(e.path) ?? 0 }));
    return { entries, total: entries.length, hasMore: false };
  }
  // A workspace lists its registered folders instead of flattening every file inside
  // them: double-click a tile to browse that folder in place.
  if (view.kind === "workspace" && view.roots?.length) {
    let metas: FileEntry[] = [];
    try {
      metas = await api.stat(view.roots);
    } catch {
      metas = [];
    }
    const entries = view.roots.map((root, i) => {
      const hit = metas[i];
      if (hit && hit.path) return { ...hit, isDir: true, kind: "folder" as const };
      return {
        path: root,
        name: basename(root) || root,
        ext: "",
        isDir: true,
        kind: "folder" as const,
        size: 0,
        mtime: 0,
        ctime: 0,
      };
    });
    entries.sort((a, b) => a.name.localeCompare(b.name, "ja"));
    return { entries, total: entries.length, hasMore: false };
  }
  const opts = { offset, limit: PAGE_SIZE, sort: settings.sort, order: settings.order };
  if (view.kind === "folder" && view.path) {
    const res = await api.list(view.path, opts);
    return { entries: res.entries, total: res.total, hasMore: res.hasMore };
  }
  if (view.roots?.length) {
    const res = await api.listRoots(view.roots, opts);
    return { entries: res.entries, total: res.total, hasMore: res.hasMore };
  }
  if (view.query) {
    const rows = await api.search({ ...view.query, limit: view.query.limit ?? 4000 });
    return { entries: rows.slice(offset, offset + PAGE_SIZE), total: rows.length, hasMore: offset + PAGE_SIZE < rows.length };
  }
  if (view.kind === "virtual") {
    const ws = state.workspaces.find((w) => w.id === view.virtualWorkspaceId);
    if (!ws || !state.virtualFolders[ws.id]) return { entries: [], total: 0, hasMore: false };
    const folder = state.virtualFolders[ws.id].find((f) => f.id === view.virtualFolderId);
    if (!folder) return { entries: [], total: 0, hasMore: false };
    const roots = folder.mode === "roots" && folder.roots?.length ? folder.roots : ws.roots || [];
    if (!roots.length) return { entries: [], total: 0, hasMore: false };
    const offset2 = Math.max(0, offset);
    const limit = Math.max(PAGE_SIZE, offset2 + PAGE_SIZE);
    const all = await api.listRoots(roots, { offset: 0, limit, sort: settings.sort, order: settings.order });
    let entries = all.entries;
    if (folder.mode === "kind" && folder.kinds?.length) {
      const set = new Set(folder.kinds);
      entries = entries.filter((e) => !e.isDir && set.has(e.kind));
    }
    const total = entries.length;
    const slice = entries.slice(offset2, offset2 + PAGE_SIZE);
    return { entries: slice, total, hasMore: offset2 + PAGE_SIZE < total };
  }
  return { entries: [], total: 0, hasMore: false };
}

const clampNumber = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Switch the palette in one paint. Elements carry colour transitions, so changing
 * the theme used to animate every panel at once and looked slow. The class turns
 * transitions off until the new colours are on screen.
 */
function applyTheme(el: HTMLElement, theme: string) {
  if (el.dataset.theme === theme) return;
  el.classList.add("theme-switching");
  el.dataset.theme = theme;
  const clear = () => el.classList.remove("theme-switching");
  requestAnimationFrame(() => requestAnimationFrame(() => window.setTimeout(clear, 60)));
  // Frames can be throttled while the window is hidden; never leave transitions
  // switched off after the theme has been applied.
  window.setTimeout(clear, 260);
}

/** Liquid glass tuning lives in settings; the CSS reads these three variables. */
export function applyGlassVars(s: {
  glassBlur?: number;
  glassBrightness?: number;
  glassShine?: number;
  glassClear?: number;
}) {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  const blur = clampNumber(Number(s.glassBlur ?? 36), 0, 80);
  const brightness = clampNumber(Number(s.glassBrightness ?? 90), 40, 150);
  const shine = clampNumber(Number(s.glassShine ?? 34), 0, 100);
  const clear = clampNumber(Number(s.glassClear ?? 0), 0, 100);
  const b = blur;
  const br = brightness / 100;
  const sh = shine / 100;
  el.style.setProperty("--glass-blur", `${b}px`);
  el.style.setProperty("--glass-bright", String(br));
  el.style.setProperty("--glass-shine", String(sh));
  // The haze is the frost the panels paint over the backdrop; the blur slider
  // also drives the real CSS blur of the wallpaper layer in styles.css.
  el.style.setProperty("--glass-haze", (b === 0 ? 0 : (0.10 + (b / 80) * 0.62)).toFixed(3));
  // 背景の透明度: 100% removes the glass veil, so the desktop shows through.
  const veil = (100 - clear) / 100;
  el.style.setProperty("--glass-veil", veil.toFixed(3));
  // Only the sheet filter has a consumer (dialogs and menus). Writing the other
  // blur filters set inline styles that no rule read, on every slider move.
  const blurScale = veil <= 0.02 ? 0 : veil;
  const filtersOff = veil <= 0.02;
  el.style.setProperty("--glass-filter-sheet", filtersOff ? "none" : `blur(${Math.round(b * 1.28 * blurScale)}px) saturate(180%) brightness(${br - 0.08})`);
  // No forced reflow here: dragging a slider fires this on every input, and reading
  // offsetHeight made Chromium lay the whole window out each time.
}

export const useStudio = create<StudioState>()((set, get) => ({
  ready: false,
  api: null,
  boot: null,
  view: { kind: "folder", label: "ホーム", path: "" },
  history: [],
  historyIndex: -1,
  listing: emptyListing,
  selection: [],
  clipboard: { paths: [], cut: false },
  lastClicked: null,
  apps: [],
  appFolders: [],
  appsLoading: false,
  appsScannedAt: 0,
  appsSort: "name",
  appsOrder: "asc",
  tags: {},
  tagCloud: [],
  workspaces: [],
  smartViews: [],
  providers: [],
  presets: [],
  settings: DEFAULT_SETTINGS,
  operations: [],
  modal: null,
  editingWorkspace: null,
  toasts: [],
  chat: [],
  chatBusy: false,
  proposal: null,
  proposalBusy: false,
  aiProgress: null,
  aiAnalyzing: null,
  scanProgress: null,
  duplicateGroups: null,
  duplicateBusy: false,
  rightTab: "preview",
  lightboxPath: null,
  renameTarget: null,
  paletteOpen: false,
  virtualFolders: {},
  virtualFilter: null,
  tabs: [],
  activeTabId: "",
  thumbEpoch: 0,
  confirm: null,
  opProgress: null,
  updateProgress: null,
  settingsTab: "ai",

  askConfirm(options) {
    // A second ask replaces the first: the old one resolves false so its await
    // never hangs.
    confirmResolve?.(false);
    return new Promise<boolean>((resolve) => {
      confirmResolve = resolve;
      set({ confirm: options });
    });
  },

  answerConfirm(ok) {
    const resolve = confirmResolve;
    confirmResolve = null;
    set({ confirm: null });
    resolve?.(ok);
  },

  nextId: (prefix) => uid(prefix),

  async init() {
    const api = await getApi();
    set({ api, settings: { ...DEFAULT_SETTINGS } });
    try {
      const boot = await api.bootstrap();
      const settings = { ...DEFAULT_SETTINGS, ...boot.settings };
      const homeView: ViewState = { kind: "folder", path: boot.home, label: basename(boot.home) || boot.home };
      const firstTab = makeTab(homeView, { viewMode: settings.viewMode, thumbSize: settings.thumbSize });
      set({
        boot,
        api,
        ready: true,
        settings,
        workspaces: boot.workspaces,
        smartViews: boot.smartViews,
        providers: boot.providers,
        presets: boot.presets,
        tagCloud: boot.tags,
        operations: boot.operations,
        view: homeView,
        tabs: [firstTab],
        activeTabId: firstTab.id,
        chat: [
          {
            id: uid("msg"),
            role: "assistant",
            content:
              "こんにちは。ファイル整理・検索・解析をお手伝いします。\n\n例:\n・「このフォルダには何が入ってる？」\n・「1GB以上の動画を見せて」\n・「このフォルダを整理して」\n\nAIを設定していない場合は、設定 → AI から Lemonade / Ollama / LM Studio / OpenAI互換API を追加してください。ファイル閲覧はAIなしでも全て使えます。",
          },
        ],
      });
      document.documentElement.dataset.theme = settings.theme;
      applyGlassVars(settings);
      await get().navigate(get().view, { push: true });
      if (!settings.onboarded) set({ modal: "onboarding" });
    } catch (err) {
      set({ ready: true, listing: { ...emptyListing, error: (err as Error).message } });
    }
  },

  async navigate(view, opts = { push: true }) {
    const myToken = ++navToken;
    const { history, historyIndex, settings, api } = get();
    if (!api) return;
    const nextHistory = opts.push
      ? [...history.slice(0, historyIndex + 1), view].slice(-60)
      : history.length
        ? history
        : [view];
    set({
      view,
      history: nextHistory,
      historyIndex: opts.push ? nextHistory.length - 1 : Math.max(0, historyIndex),
      selection: [],
      lastClicked: null,
      listing: { ...emptyListing, loading: true },
    });
    try {
      const res = await fetchView(get(), api, view, 0, settings);
      if (myToken !== navToken) return;
      set({
        listing: { entries: res.entries, total: res.total, hasMore: res.hasMore, loading: false, error: null },
      });
      set((s) => ({ tabs: commitTabs(s, true) }));
      void get().refreshTags(res.entries.map((e) => e.path));
    } catch (err) {
      if (myToken !== navToken) return;
      set({ listing: { ...emptyListing, loading: false, error: (err as Error).message } });
      set((s) => ({ tabs: commitTabs(s, true) }));
    }
  },

  openFolder(path) {
    return get().navigate({ kind: "folder", path, label: basename(path) || path });
  },

  async openWorkspace(id) {
    const ws = get().workspaces.find((w) => w.id === id);
    if (!ws) return;
    if (!ws.roots.length) {
      get().toast(`「${ws.name}」にフォルダが登録されていません。編集からフォルダを追加してください。`, "info");
      return;
    }
    if (ws.roots.length === 1) return get().openFolder(ws.roots[0]);
    return get().navigate({ kind: "workspace", id, roots: ws.roots, label: `${ws.icon} ${ws.name}` });
  },

  async openSmartView(id) {
    const sv = get().smartViews.find((s) => s.id === id);
    if (!sv) return;
    return get().navigate({ kind: "smart", id, query: sv.query, label: `${sv.icon} ${sv.name}` });
  },

  async openApps() {
    return get().navigate({ kind: "apps", label: "アプリ" });
  },

  async openCalendar() {
    return get().navigate({ kind: "calendar", label: "予定" });
  },

  notifyDesktop(title, body) {
    const s = get();
    if (s.settings.notifications === false) return;
    if (!s.api || !isDesktop) return;
    void s.api.notify?.(title, body).catch(() => {
      /* notifications are best-effort */
    });
  },

  async loadApps(force = false) {
    const api = get().api;
    if (!api || get().appsLoading) return;
    set({ appsLoading: true });
    try {
      const res = await api.listApps(force);
      set({
        apps: res.apps,
        appFolders: res.folders || [],
        appsScannedAt: res.scannedAt,
        appsLoading: false,
      });
    } catch (err) {
      set({ appsLoading: false });
      get().toast((err as Error).message, "error");
    }
  },

  setAppsSort(sort) {
    const { appsSort, appsOrder } = get();
    set({ appsSort: sort, appsOrder: appsSort === sort && appsOrder === "asc" ? "desc" : "asc" });
  },

  async launchApp(path) {
    const name = basename(path).replace(/\.(exe|lnk)$/i, "");
    try {
      await get().api?.openPath(path);
      const st = get();
      st.toast(`「${name}」を起動しました`, "success");
      // Opening notifications can be turned off on their own in Settings.
      if (st.settings.openNotifications !== false) st.notifyDesktop("アプリを起動しました", name);
    } catch (err) {
      const msg = (err as Error).message;
      get().toast(msg, "error");
      get().notifyDesktop("アプリを起動できませんでした", `${name}: ${msg}`);
    }
  },

  async runElevated(path) {
    const name = basename(path).replace(/\.(exe|lnk|msc|bat|cmd)$/i, "");
    try {
      await get().api?.runElevated(path);
      get().toast(`「${name}」を管理者として実行しました`, "success");
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async addAppsFromFolders(paths) {
    const api = get().api;
    if (!api || !paths?.length) return;
    set({ appsLoading: true });
    try {
      let added = 0;
      let found = 0;
      for (const dir of paths) {
        const res = await api.scanAppFolder(dir);
        added += res.apps.length;
        found += res.total;
      }
      set({ appsLoading: false });
      await get().loadApps(false);
      get().toast(
        added
          ? `${added}件のアプリを追加しました`
          : `${found}件のファイルを調べましたが、追加するアプリはありませんでした`,
        added ? "success" : "info",
      );
    } catch (err) {
      set({ appsLoading: false });
      get().toast((err as Error).message, "error");
    }
  },

  async addApps(paths) {
    const api = get().api;
    if (!api || !paths?.length) return;
    try {
      const res = await api.addApps(paths);
      if (res.apps.length) {
        await get().loadApps(false);
        get().toast(`${res.apps.length}件のアプリを一覧に追加しました`, "success");
      } else {
        get().toast("追加できるアプリがありませんでした（すでに一覧にあります）", "info");
      }
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async createShortcuts(paths) {
    const api = get().api;
    if (!api || !paths?.length) return;
    try {
      const results = await api.createShortcut(paths);
      const ok = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok);
      if (ok) {
        get().toast(
          failed.length ? `${ok}件のショートカットを作成しました（${failed.length}件失敗）` : `${ok}件のショートカットを作成しました`,
          failed.length ? "info" : "success",
        );
        void get().reload();
      } else {
        get().toast(failed[0]?.error || "ショートカットを作成できませんでした", "error");
      }
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async saveAppFolders(folders) {
    const api = get().api;
    set({ appFolders: folders });
    if (!api) return;
    try {
      const saved = await api.saveAppFolders(folders);
      set({ appFolders: saved });
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async createAppFolder(name) {
    const clean = name.trim();
    if (!clean) return;
    const folder: AppFolder = {
      id: `af_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: clean.slice(0, 60),
      paths: [],
    };
    await get().saveAppFolders([...get().appFolders, folder]);
  },

  async renameAppFolder(id, name) {
    const clean = name.trim();
    if (!clean) return;
    await get().saveAppFolders(
      get().appFolders.map((f) => (f.id === id ? { ...f, name: clean.slice(0, 60) } : f)),
    );
  },

  async deleteAppFolder(id) {
    await get().saveAppFolders(get().appFolders.filter((f) => f.id !== id));
  },

  async moveAppToFolder(path, folderId) {
    const key = path.toLowerCase();
    if (folderId && !get().appFolders.some((f) => f.id === folderId)) return;
    await get().saveAppFolders(
      get().appFolders.map((f) => {
        const paths = f.paths.filter((p) => p.toLowerCase() !== key);
        if (f.id === folderId) paths.push(path);
        return { ...f, paths };
      }),
    );
  },

  async removeApp(path) {
    const api = get().api;
    if (!api) return;
    try {
      const ok = await api.removeApp(path);
      if (ok) {
        const key = path.toLowerCase();
        set({
          apps: get().apps.filter((a) => a.path.toLowerCase() !== key),
          appFolders: get().appFolders.map((f) => ({
            ...f,
            paths: f.paths.filter((p) => p.toLowerCase() !== key),
          })),
        });
        get().toast("一覧から削除しました", "success");
      }
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async removeApps(paths) {
    const api = get().api;
    if (!api || !paths?.length) return;
    const keys = new Set(paths.map((p) => p.toLowerCase()));
    try {
      let removed = 0;
      for (const p of paths) {
        try {
          if (await api.removeApp(p)) removed++;
        } catch {
          /* one failed entry must not stop the batch */
        }
      }
      set({
        apps: get().apps.filter((a) => !keys.has(a.path.toLowerCase())),
        appFolders: get().appFolders.map((f) => ({
          ...f,
          paths: f.paths.filter((p) => !keys.has(p.toLowerCase())),
        })),
      });
      if (removed) get().toast(`${removed}件を一覧から削除しました`, "success");
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  openTag(tag) {
    return get().navigate({
      kind: "tag",
      tag,
      query: { tags: [tag], orderBy: "mtime" },
      label: `🏷 #${tag}`,
    });
  },

  openQuery(query, label) {
    return get().navigate({ kind: "search", query, label });
  },

  async openPaths(paths, label, query) {
    return get().navigate({ kind: "search", paths, query, label });
  },

  async back() {
    const { historyIndex, history } = get();
    if (historyIndex <= 0) return;
    const idx = historyIndex - 1;
    set({ historyIndex: idx });
    await get().navigate(history[idx], { push: false });
    set({ historyIndex: idx });
  },

  async forward() {
    const { historyIndex, history } = get();
    if (historyIndex >= history.length - 1) return;
    const idx = historyIndex + 1;
    set({ historyIndex: idx });
    await get().navigate(history[idx], { push: false });
    set({ historyIndex: idx });
  },

  async up() {
    const { view, api } = get();
    if (view.kind === "folder" && view.path && api) {
      const parent = dirname(view.path);
      if (parent && parent !== view.path) return get().openFolder(parent);
    }
    const home = get().boot?.home;
    if (home) return get().openFolder(home);
  },

  async reload() {
    const myToken = ++navToken;
    const { view, settings, api } = get();
    if (!api) return;
    const offset = get().listing.entries.length;
    try {
      // Skip the main-process name/stat caches so edits and fresh thumbnails show up now.
      await api.clearFsCache();
    } catch {
      /* older main process without the channel */
    }
    try {
      const res = await fetchView(get(), api, view, 0, settings);
      if (myToken !== navToken) return;
      set({ listing: { entries: res.entries, total: res.total, hasMore: res.hasMore, loading: false, error: null } });
      // New epoch: every thumbnail re-reads its file, so edits show up immediately.
      set({ thumbEpoch: Date.now() });
      void get().refreshTags(res.entries.slice(0, offset || 400).map((e) => e.path));
    } catch (err) {
      set({ listing: { ...get().listing, error: (err as Error).message, loading: false } });
    }
  },

  async loadMore() {
    const { listing, view, settings, api } = get();
    // Return before taking a token. Bumping navToken here while a navigate() was
    // still loading made that navigate drop its result (stale token) and left the
    // "読み込み中…" bar on screen forever until a manual reload.
    if (!api || listing.loading || !listing.hasMore) return;
    const myToken = ++navToken;
    const offset = listing.entries.length;
    set({ listing: { ...listing, loading: true } });
    try {
      const res = await fetchView(get(), api, view, offset, settings);
      if (myToken !== navToken) return;
      const seen = new Set(listing.entries.map((e) => e.path));
      const merged = [...listing.entries, ...res.entries.filter((e) => !seen.has(e.path))];
      set({ listing: { entries: merged, total: res.total, hasMore: res.hasMore, loading: false, error: null } });
      void get().refreshTags(res.entries.map((e) => e.path));
    } catch (err) {
      set({ listing: { ...get().listing, loading: false, error: (err as Error).message } });
    }
  },

  async sortBy(sort) {
    const { settings } = get();
    // Explorer style: a new column starts in its natural direction (newest first
    // for dates, biggest first for sizes), and a second click flips it.
    if (settings.sort !== sort) {
      return get().setSort(sort, sort === "date" || sort === "size" ? "desc" : "asc");
    }
    return get().setSort(sort, settings.order === "asc" ? "desc" : "asc");
  },

  async extractArchives(paths) {
    const api = get().api;
    if (!api || !paths.length) return;
    let ok = 0;
    let last = "";
    for (const path of paths) {
      try {
        const res = await api.extractArchive(path);
        ok++;
        last = res.path;
      } catch (err) {
        const name = path.split(/[\\/]/).pop() || path;
        get().toast(`展開に失敗しました: ${name} — ${(err as Error).message}`, "error");
      }
    }
    if (!ok) return;
    get().toast(ok === 1 ? `展開しました: ${last.split(/[\\/]/).pop() || last}` : `${ok} 件を展開しました`, "success");
    await get().reload();
    if (last) void api.revealPath(last);
  },

  async setSort(sort, order) {
    const { settings } = get();
    if (settings.sort === sort && settings.order === order) return;
    await get().patchSettings({ sort, order });
    const { api, view } = get();
    if (!api) return;
    set({ listing: { ...get().listing, loading: true } });
    try {
      const res = await fetchView(get(), api, view, 0, get().settings);
      set({ listing: { entries: res.entries, total: res.total, hasMore: res.hasMore, loading: false, error: null } });
    } catch (err) {
      set({ listing: { ...get().listing, loading: false, error: (err as Error).message } });
    }
  },

  select(path, mode = {}) {
    const { selection, listing, lastClicked } = get();
    if (mode.shift && lastClicked) {
      const paths = listing.entries.map((e) => e.path);
      const a = paths.indexOf(lastClicked);
      const b = paths.indexOf(path);
      if (a >= 0 && b >= 0) {
        const [start, end] = a < b ? [a, b] : [b, a];
        set({ selection: paths.slice(start, end + 1) });
        return;
      }
    }
    if (mode.ctrl) {
      set({
        selection: selection.includes(path) ? selection.filter((p) => p !== path) : [...selection, path],
        lastClicked: path,
      });
      return;
    }
    set({ selection: [path], lastClicked: path });
  },

  async togglePin(path) {
    const list = get().settings.pinnedPaths || [];
    const pinned = list.includes(path);
    await get().patchSettings({ pinnedPaths: pinned ? list.filter((p) => p !== path) : [...list, path] });
    get().toast(pinned ? "ピン留めを解除しました" : "ピン留めしました", "success");
  },

  async copyPath(text) {
    if (!text) return;
    const api = get().api;
    try {
      const ok = api ? await api.copyText(text) : false;
      get().toast(ok ? "パスをコピーしました" : "パスをコピーできませんでした", ok ? "success" : "error");
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async openPinned(path) {
    const api = get().api;
    if (path === "::trash") {
      try {
        await api?.openPath("shell:RecycleBinFolder");
      } catch (err) {
        get().toast((err as Error).message, "error");
      }
      return;
    }
    let isDir = false;
    if (api) {
      try {
        const [meta] = await api.stat([path]);
        isDir = Boolean(meta?.isDir);
      } catch {
        // A pin whose target is gone falls through to revealing the parent folder.
        isDir = false;
      }
    }
    // A pinned folder opens its contents (like a sidebar shortcut), a pinned file
    // still opens its folder with the file selected.
    if (isDir) return get().openFolder(path);
    await get().openFolder(dirname(path));
    get().select(path);
    requestAnimationFrame(() => {
      document.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" });
    });
  },

  selectAll() {
    set({ selection: get().listing.entries.map((e) => e.path) });
  },

  clearSelection() {
    set({ selection: [], lastClicked: null });
  },

  setLastClicked(path) {
    set({ lastClicked: path });
  },

  async patchSettings(patch) {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    // View mode / thumbnail size belong to the active tab as well as to the defaults.
    if (patch.viewMode !== undefined || patch.thumbSize !== undefined) {
      const tabId = get().activeTabId;
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, viewMode: next.viewMode, thumbSize: next.thumbSize } : t)),
      }));
    }
    if (patch.theme) applyTheme(document.documentElement, patch.theme);
    applyGlassVars(next);
    const api = get().api;
    if (api && isDesktop) {
      try {
        await api.saveSettings(patch);
      } catch (err) {
        get().toast(`設定の保存に失敗しました: ${(err as Error).message}`, "error");
      }
    }
  },

  toggleTheme() {
    return get().patchSettings({ theme: get().settings.theme === "dark" ? "light" : "dark" });
  },

  toggleGlass() {
    const s = get().settings;
    if (s.theme === "glass") return get().patchSettings({ theme: "dark" });
    return get().patchSettings({ theme: "glass" });
  },

  toast(text, kind = "info") {
    const id = uid("toast");
    set({ toasts: [...get().toasts, { id, kind, text }].slice(-4) });
    setTimeout(() => get().dismissToast(id), kind === "error" ? 8000 : 4000);
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },

  setModal(modal) {
    set({ modal, editingWorkspace: null });
  },

  setRightTab(tab) {
    set({ rightTab: tab });
  },

  setLightbox(path) {
    set({ lightboxPath: path });
  },

  setRenameTarget(path) {
    set({ renameTarget: path });
  },

  async refreshTags(paths) {
    const api = get().api;
    if (!api) return;
    const target = paths?.length ? paths : get().listing.entries.slice(0, 600).map((e) => e.path);
    if (!target.length) return;
    try {
      const chunk = target.slice(0, 600);
      const map = await api.tagsFor(chunk);
      set({ tags: { ...get().tags, ...map } });
    } catch {
      /* tags are optional */
    }
  },

  async addTag(tag, paths) {
    const api = get().api;
    if (!api) return;
    const target = paths?.length ? paths : get().selection.length ? get().selection : [];
    if (!target.length) return;
    try {
      const map = await api.setTag(target, tag, "user");
      set({ tags: { ...get().tags, ...map } });
      void get().refreshTagCloud();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async removeTag(tag, path) {
    const api = get().api;
    if (!api) return;
    const existing = get().tags[path]?.find((t) => t.tag === tag);
    try {
      const map = await api.removeTag([path], tag, existing?.source || "user");
      set({ tags: { ...get().tags, ...map } });
      void get().refreshTagCloud();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async refreshTagCloud() {
    const api = get().api;
    if (!api) return;
    try {
      set({ tagCloud: await api.listTags() });
    } catch {
      /* ignore */
    }
  },

  async refreshProviders() {
    const api = get().api;
    if (!api) return;
    try {
      set({ providers: await api.providers() });
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async refreshOperations() {
    const api = get().api;
    if (!api) return;
    try {
      set({ operations: await api.operations() });
    } catch {
      /* ignore */
    }
  },

  async createFolder() {
    const { api, view } = get();
    if (!api || !view.path) return;
    const name = window.prompt("新しいフォルダの名前", "新しいフォルダ");
    if (!name) return;
    try {
      await api.mkdir(view.path, name);
      get().toast(`フォルダを作成しました: ${name}`, "success");
      await get().reload();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async renamePath(path, newName) {
    const api = get().api;
    if (!api) return;
    try {
      await api.rename(path, newName);
      get().toast("名前を変更しました", "success");
      await get().reload();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async deleteSelection() {
    const { api, selection, listing } = get();
    if (!api || !selection.length) return;
    const names = listing.entries.filter((e) => selection.includes(e.path)).map((e) => e.name);
    const ok = await get().askConfirm({
      title: `${selection.length}件をゴミ箱へ移動しますか？`,
      items: names,
      note: "ゴミ箱から復元できます。",
      confirmLabel: "ゴミ箱へ移動",
    });
    if (!ok) return;
    try {
      const results = await api.trash(selection);
      const failed = results.filter((r) => !r.ok);
      if (!failed.length) {
        get().toast(`${results.length}件をゴミ箱へ移動しました`, "success");
      } else {
        if (results.length > failed.length) {
          get().toast(`${results.length - failed.length}件をゴミ箱へ移動しました`, "success");
        }
        // Network drives / NAS have no Recycle Bin: offer a permanent delete explicitly.
        const retry = await get().askConfirm({
          title: "完全に削除しますか？",
          message: `${failed.length}件はゴミ箱へ移動できませんでした（ネットワークドライブなど、ゴミ箱が使えない場所です）。`,
          items: failed.map((f) => basename(f.path)),
          note: "この操作は元に戻せません。",
          confirmLabel: "完全に削除",
          danger: true,
        });
        if (retry) {
          const deleted = await api.deletePaths(failed.map((f) => f.path));
          const deletedOk = deleted.filter((d) => d.ok).length;
          get().toast(`${deletedOk}件を完全に削除しました`, deletedOk === deleted.length ? "success" : "error");
          const deleteFail = deleted.find((d) => !d.ok);
          if (deleteFail) get().toast(deleteFail.error || "削除できませんでした", "error");
        } else if (failed[0]?.error) {
          get().toast(failed[0].error, "error");
        }
      }
      set({ selection: [] });
      if (get().view.kind === "duplicates") await get().findDuplicates();
      else await get().reload();
      void get().refreshOperations();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  copySelection(cut = false) {
    const { selection } = get();
    if (!selection.length) return;
    set({ clipboard: { paths: [...selection], cut } });
    get().toast(`${selection.length}件を${cut ? "切り取り" : "コピー"}しました`, "info");
  },

  async paste(destDir) {
    const clip = get().clipboard;
    const api = get().api;
    if (!api || !clip.paths.length) return;
    const target = destDir.replace(/[\\/]+$/, "");
    if (!clip.cut) {
      // Copy keeps the clipboard alive, exactly like Explorer.
      await get().movePaths(clip.paths, target, "copy");
      return;
    }
    const movable = clip.paths.filter((p) => dirname(p).toLowerCase() !== target.toLowerCase());
    if (!movable.length) {
      get().toast("同じフォルダには移動できません", "info");
      return;
    }
    const results = await get().movePaths(movable, target, "move");
    const moved = new Set(
      results.filter((r) => r.ok && r.dest && r.dest !== r.src).map((r) => r.src),
    );
    const left = clip.paths.filter((p) => !moved.has(p));
    // Keep whatever could not be moved so a failed cut/paste can be retried.
    set({ clipboard: left.length ? { paths: left, cut: true } : { paths: [], cut: false } });
  },

  async movePaths(paths, destDir, mode) {
    const api = get().api;
    if (!api) return [];
    try {
      const results = await api.transfer(paths, destDir, mode);
      const done = results.filter((r) => r.ok && r.dest && r.dest !== r.src);
      const failed = results.filter((r) => !r.ok);
      if (done.length) {
        get().toast(
          `${done.length}件を${mode === "move" ? "移動" : "コピー"}しました`,
          failed.length ? "error" : "success",
        );
      }
      if (failed.length) get().toast(failed[0].error || "一部失敗しました", "error");
      await get().reload();
      // Show what just arrived so a paste is visibly confirmed.
      const current = get().view.path;
      if (current && done.length && current.toLowerCase() === destDir.toLowerCase()) {
        const dests = done.map((r) => r.dest as string);
        set({ selection: dests, lastClicked: dests[dests.length - 1] });
      }
      void get().refreshOperations();
      return results;
    } catch (err) {
      get().toast((err as Error).message, "error");
      return paths.map((src) => ({ ok: false, src }));
    }
  },

  async saveWorkspace(ws) {
    const api = get().api;
    if (!api) return;
    try {
      const workspaces = await api.saveWorkspace(ws);
      set({ workspaces, editingWorkspace: null, modal: null });
      get().toast(`ワークスペース「${ws.name}」を保存しました`, "success");
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async deleteWorkspace(id) {
    const api = get().api;
    if (!api) return;
    try {
      const workspaces = await api.deleteWorkspace(id);
      set({ workspaces, editingWorkspace: null, modal: null });
      if (get().view.kind === "workspace" && get().view.id === id) {
        const home = get().boot?.home;
        if (home) await get().openFolder(home);
      }
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async moveWorkspace(id, direction) {
    const api = get().api;
    const list = get().workspaces;
    const from = list.findIndex((w) => w.id === id);
    const to = from + direction;
    if (!api || from < 0 || to < 0 || to >= list.length) return;
    const next = [...list];
    [next[from], next[to]] = [next[to], next[from]];
    set({ workspaces: next });
    try {
      const saved = await api.reorderWorkspaces(next.map((w) => w.id));
      set({ workspaces: saved });
    } catch (err) {
      set({ workspaces: list });
      get().toast((err as Error).message, "error");
    }
  },

  async movePin(path, direction) {
    const list = [...(get().settings.pinnedPaths || [])];
    const from = list.indexOf(path);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]];
    await get().patchSettings({ pinnedPaths: list });
  },

  async saveSmartView(view) {
    const api = get().api;
    if (!api) return;
    try {
      const smartViews = await api.saveSmartView(view);
      set({ smartViews, modal: null });
      get().toast(`スマートビュー「${view.name}」を保存しました`, "success");
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async scanIndex() {
    const api = get().api;
    if (!api) return;
    get().toast("インデックス作成を開始しました（バックグラウンドで実行されます）", "info");
    set({ scanProgress: { indexed: 0 } });
    try {
      await api.scan();
      const stats = await api.indexStats();
      const boot = get().boot;
      set({
        tagCloud: stats.tags,
        scanProgress: null,
        boot: boot ? { ...boot, scanStates: stats.scanStates as BootstrapData["scanStates"] } : boot,
      });
      get().toast("インデックス作成が完了しました", "success");
    } catch (err) {
      set({ scanProgress: null });
      get().toast((err as Error).message, "error");
    }
  },

  async undoOperation(id) {
    const api = get().api;
    if (!api) return;
    try {
      await api.undo(id);
      get().toast("操作を元に戻しました", "success");
      await get().refreshOperations();
      await get().reload();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async redoOperation(id) {
    const api = get().api;
    if (!api) return;
    try {
      await api.redo(id);
      get().toast("操作をやり直しました", "success");
      await get().refreshOperations();
      await get().reload();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  async findDuplicates() {
    const api = get().api;
    if (!api) return;
    const alreadyOpen = get().view.kind === "duplicates";
    set({ duplicateBusy: true });
    get().toast("重複ファイルを検出しています…", "info");
    try {
      const roots = get().view.roots || get().settings.allowedRoots;
      const groups = await api.findDuplicates(roots, 1024);
      set({ duplicateGroups: groups, duplicateBusy: false, modal: null });
      if (!groups.length) {
        // Deleting the last duplicates should leave an empty result view, not stale rows.
        if (get().view.kind === "duplicates") {
          set({ listing: { ...emptyListing }, selection: [], lastClicked: null });
        }
        get().toast("重複ファイルは見つかりませんでした", "info");
        return;
      }
      // Show every copy in the main area (multi-select + Delete works there).
      await get().navigate(
        { kind: "duplicates", label: `🧬 重複ファイル（${groups.length}組）` },
        { push: !alreadyOpen },
      );
      get().toast(`${groups.length}組の重複を検出しました`, "success");
    } catch (err) {
      set({ duplicateBusy: false, duplicateGroups: [] });
      get().toast((err as Error).message, "error");
    }
  },

  async sendChat(text) {
    const api = get().api;
    if (!api) return;
    const { view, listing, selection, providers } = get();
    const provider = providers.find((p) => p.id === get().settings.providerOrder[0]) || providers[0];
    const userMsg: ChatMessage = { id: uid("msg"), role: "user", content: text };
    const pendingId = uid("msg");
    set({
      chat: [...get().chat, userMsg, { id: pendingId, role: "assistant", content: "", pending: true }],
      chatBusy: true,
      rightTab: "chat",
    });
    try {
      const kindCounts: Record<string, number> = {};
      for (const e of listing.entries) kindCounts[e.kind] = (kindCounts[e.kind] || 0) + 1;
      const history = get()
        .chat.filter((m) => !m.pending && !m.error)
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content }));
      // Everything sent over IPC must be structured-cloneable: functions here made
      // every chat request fail with "An object could not be cloned."
      const res = await api.chat({
        messages: [...history, { role: "user", content: text }],
        providerId: provider?.id,
        context: {
          viewLabel: view.label,
          path: view.path,
          roots: view.roots || (view.path ? [view.path] : []),
          total: listing.total,
          kindCounts,
          selection,
          allowedRoots: get().settings.allowedRoots,
        },
      });
      const actions = res.actions?.length ? res.actions : undefined;
      set({
        chatBusy: false,
        chat: get().chat.map((m) =>
          m.id === pendingId
            ? {
                ...m,
                pending: false,
                content: res.text,
                trace: res.trace,
                files: res.files,
                actions,
                actionState: actions ? "pending" : undefined,
              }
            : m,
        ),
      });
    } catch (err) {
      set({
        chatBusy: false,
        chat: get().chat.map((m) =>
          m.id === pendingId ? { ...m, pending: false, error: true, content: (err as Error).message } : m,
        ),
      });
    }
  },

  async executeChatActions(messageId) {
    const api = get().api;
    const msg = get().chat.find((m) => m.id === messageId);
    if (!api || !msg?.actions?.length || msg.actionState === "running") return;
    const operations: OrganizeOperation[] = msg.actions.map((a) => ({
      type: a.type,
      source: a.source,
      destination: a.destination,
      reason: a.reason,
    }));
    const root = get().view.path || (operations[0]?.source ? dirname(operations[0].source) : "");
    const patch = (next: Partial<ChatMessage>) =>
      set({ chat: get().chat.map((m) => (m.id === messageId ? { ...m, ...next } : m)) });
    patch({ actionState: "running", actionError: undefined });
    try {
      const res = await api.executeOrganize({ root, operations, title: "AI操作" });
      patch({ actionState: "done", operationId: res.entryId });
      const permanent = await offerPermanentDelete(res.results);
      const okCount = res.okCount + permanent;
      const failCount = res.failCount - permanent;
      get().toast(
        `AIの操作を実行しました: ${okCount}件成功${failCount ? ` / ${failCount}件失敗` : ""}`,
        failCount ? "error" : "success",
      );
      const failed = res.results.filter((r) => !r.ok && !(r.noTrash && permanent));
      if (failed.length) get().toast(failed[0].error || "一部の操作に失敗しました", "error");
      await get().reload();
      await get().refreshOperations();
      await get().refreshTagCloud();
    } catch (err) {
      patch({ actionState: "pending", actionError: (err as Error).message });
      get().toast((err as Error).message, "error");
    }
  },

  dismissChatActions(messageId) {
    set({
      chat: get().chat.map((m) => (m.id === messageId ? { ...m, actionState: "dismissed" } : m)),
    });
  },

  async undoChatAction(messageId) {
    const api = get().api;
    const msg = get().chat.find((m) => m.id === messageId);
    if (!api || !msg?.operationId) return;
    try {
      await api.undo(msg.operationId);
      set({ chat: get().chat.map((m) => (m.id === messageId ? { ...m, actionUndone: true } : m)) });
      get().toast("操作を元の状態に戻しました", "success");
      await get().reload();
      await get().refreshOperations();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  clearChat() {
    set({ chat: [] });
  },

  async analyzeFiles(paths) {
    const api = get().api;
    if (!api) return;
    const target = paths?.length ? paths : get().selection.length ? get().selection : [];
    if (!target.length) {
      get().toast("解析するファイルを選択してください（Ctrl+Shift+A）", "info");
      return;
    }
    const provider = get().providers.find((p) => p.id === get().settings.providerOrder[0]) || get().providers[0];
    const entries = target
      .map((p) => get().listing.entries.find((e) => e.path === p))
      .filter((e): e is FileEntry => Boolean(e) && e?.isDir === false)
      .slice(0, 24);
    if (!entries.length) {
      get().toast("解析対象のファイルがありません", "info");
      return;
    }
    set({ aiAnalyzing: `解析中… 0/${entries.length}`, aiProgress: { total: entries.length, index: 0 } });
    try {
      const files = [];
      for (const e of entries) {
        const payload: { path: string; name: string; size: number; mtime: number; frames?: string[] } = {
          path: e.path, name: e.name, size: e.size, mtime: e.mtime,
        };
        if (e.kind === "video" && isDesktop) {
          try {
            payload.frames = await captureFrames(api.fileUrl(e.path), 2);
          } catch {
            /* frame capture is best-effort */
          }
        }
        files.push(payload);
      }
      const res = await api.analyze({ files, providerId: provider?.id });
      const ok = res.results.filter((r) => r.ok).length;
      const failed = res.results.filter((r) => !r.ok);
      set({ aiAnalyzing: null, aiProgress: null, tagCloud: res.tags });
      get().toast(`AI解析が完了しました（${ok}件）`, failed.length ? "error" : "success");
      if (failed.length) get().toast(failed[0].error || "一部の解析に失敗しました", "error");
      await get().refreshTags(target);
    } catch (err) {
      set({ aiAnalyzing: null, aiProgress: null });
      get().toast((err as Error).message, "error");
    }
  },

  async proposeOrganization(instruction) {
    const api = get().api;
    if (!api) return;
    const { view, selection, listing } = get();
    const root = view.path || view.roots?.[0];
    if (!root) {
      get().toast("整理したいフォルダを開いてから実行してください", "info");
      return;
    }
    const provider = get().providers.find((p) => p.id === get().settings.providerOrder[0]) || get().providers[0];
    set({ proposalBusy: true, rightTab: "chat" });
    const notice = provider && !provider.local
      ? `⚠ オンラインAI（${provider.name}）にファイル名とメタデータを送信します。`
      : "";
    get().toast(`整理案を作成しています… ${notice}`, "info");
    try {
      const proposal = await api.propose({
        root,
        instruction: instruction || "このフォルダを用途・プロジェクト・種類ごとに整理してください。",
        providerId: provider?.id,
        paths: selection.length && listing.entries.length ? selection : undefined,
      });
      set({ proposal, proposalBusy: false });
      get().toast(
        `整理案を作成しました（操作 ${proposal.operations.length}件 / 未分類 ${proposal.unclassified.length}件）`,
        "success",
      );
    } catch (err) {
      set({ proposalBusy: false });
      get().toast((err as Error).message, "error");
    }
  },

  async executeProposal(operations) {
    const api = get().api;
    if (!api) return;
    const proposal = get().proposal;
    if (!proposal || !operations.length) {
      get().toast("実行する操作を選択してください", "info");
      return;
    }
    try {
      const res = await api.executeOrganize({ root: proposal.root, operations });
      set({ proposal: null });
      const permanent = await offerPermanentDelete(res.results);
      const okCount = res.okCount + permanent;
      const failCount = res.failCount - permanent;
      get().toast(`実行完了: ${okCount}件成功${failCount ? ` / ${failCount}件失敗` : ""}`, failCount ? "error" : "success");
      const failed = res.results.filter((r) => !r.ok && !(r.noTrash && permanent));
      if (failed.length) get().toast(failed[0].error || "一部の操作に失敗しました", "error");
      await get().reload();
      await get().refreshOperations();
      await get().refreshTagCloud();
    } catch (err) {
      get().toast((err as Error).message, "error");
    }
  },

  dismissProposal() {
    set({ proposal: null });
  },

  async addProvider(presetId) {
    const preset = get().presets.find((p) => p.id === presetId);
    const id = presetId === "custom" ? uid("prov") : presetId;
    if (get().providers.some((p) => p.id === id)) {
      get().toast("そのプロバイダーは既に追加されています", "info");
      return;
    }
    const config: ProviderConfig = {
      id,
      presetId,
      name: preset?.label || presetId,
      endpoint: preset?.endpoint || "",
      model: "",
      temperature: 0.2,
      maxTokens: 2048,
      local: Boolean(preset?.local),
      requiresKey: Boolean(preset?.requiresKey),
      hasKey: false,
      capabilities: { text: true, vision: false, audio: false, json: true, tools: true },
    };
    set({
      providers: [...get().providers, config],
      settings: { ...get().settings, providerOrder: [...get().settings.providerOrder, id] },
      modal: "settings",
    });
  },

  async newTab(view) {
    const s = get();
    const target: ViewState = view ?? { kind: "folder", label: "ホーム", path: s.boot?.home || "" };
    const tab = makeTab(target, { viewMode: s.settings.viewMode, thumbSize: s.settings.thumbSize });
    // Load the tab without carrying the previous tab's history over.
    set({
      tabs: [...commitTabs(s), tab],
      activeTabId: tab.id,
      view: tab.view,
      history: tab.history,
      historyIndex: tab.historyIndex,
      listing: { ...emptyListing, loading: true },
      selection: [],
      lastClicked: null,
    });
    applyGlassVars(get().settings);
    await get().navigate(target, { push: false });
  },

  async closeTab(id) {
    const s = get();
    if (s.tabs.length <= 1) {
      get().toast("最後のタブは閉じられません", "info");
      return;
    }
    const idx = s.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const tabs = commitTabs(s);
    const remaining = tabs.filter((t) => t.id !== id);
    if (id !== s.activeTabId) {
      set({ tabs: remaining });
      return;
    }
    const next = remaining[Math.min(idx, remaining.length - 1)];
    set({
      tabs: remaining,
      activeTabId: next.id,
      view: next.view,
      history: next.history,
      historyIndex: next.historyIndex,
      listing: next.loaded ? next.listing : { ...emptyListing, loading: true },
      selection: next.selection,
      lastClicked: next.lastClicked,
      settings: { ...s.settings, viewMode: next.viewMode, thumbSize: next.thumbSize },
    });
    applyGlassVars(get().settings);
    if (!next.loaded) await get().navigate(next.view, { push: false });
  },

  switchTab(id) {
    const s = get();
    if (id === s.activeTabId) return;
    const tabs = commitTabs(s);
    const next = tabs.find((t) => t.id === id);
    if (!next) return;
    set({
      tabs,
      activeTabId: id,
      view: next.view,
      history: next.history,
      historyIndex: next.historyIndex,
      listing: next.loaded ? next.listing : { ...emptyListing, loading: true },
      selection: next.selection,
      lastClicked: next.lastClicked,
      settings: { ...s.settings, viewMode: next.viewMode, thumbSize: next.thumbSize },
    });
    applyGlassVars(get().settings);
    if (!next.loaded) void get().navigate(next.view, { push: false });
  },

  duplicateTab(id) {
    const s = get();
    const tab = s.tabs.find((t) => t.id === id);
    if (!tab) return;
    const look = { viewMode: tab.viewMode, thumbSize: tab.thumbSize };
    const newT = makeTab(tab.view, look);
    set({
      tabs: [...commitTabs(s), newT],
      activeTabId: newT.id,
      view: newT.view,
      history: newT.history,
      historyIndex: newT.historyIndex,
      listing: { ...emptyListing, loading: true },
      selection: [],
      lastClicked: null,
      settings: { ...s.settings, viewMode: newT.viewMode, thumbSize: newT.thumbSize },
    });
    applyGlassVars(get().settings);
    void get().navigate(newT.view, { push: false });
  },

  refreshTab(id) {
    const s = get();
    if (id === s.activeTabId) {
      void get().reload();
      return;
    }
    set({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, loaded: false, listing: emptyListing } : t)) });
  },

  moveTab(id, toIndex) {
    const s = get();
    const tabs = commitTabs(s);
    const from = tabs.findIndex((t) => t.id === id);
    if (from < 0) return;
    const rest = tabs.slice();
    const [tab] = rest.splice(from, 1);
    const to = Math.max(0, Math.min(rest.length, toIndex));
    if (to === from) return;
    rest.splice(to, 0, tab);
    set({ tabs: rest });
  },
}));

