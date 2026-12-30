import type {
  AppEntry, AiAction, AppFolder, AiAnalysisResult, BootstrapData, CalendarEventsResult, ChatMessage, DirListing, FileEntry, FileKind, FileTag,
  IntegrationStatus, LanStatus, OperationRecord, OrganizeOperation, Proposal, ProviderConfig, SearchQuery, SmartView,
  TagCount, Workspace,
} from "./types";

export interface DiskUsage {
  path: string;
  total: number;
  free: number;
  used: number;
}

export interface OpProgress {
  kind: "move" | "copy" | "trash" | "delete" | string;
  label?: string;
  done: number;
  total: number;
  current?: string;
  finished?: boolean;
}

export interface FolderSize {
  path: string;
  bytes: number;
  files: number;
  dirs: number;
  complete: boolean;
}

/** Screen capture of the display behind the window, in physical pixels. */
export interface GlassCapture {
  data: string;
  wx: number;
  wy: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  scale: number;
}

/** Window/display geometry for the liquid-glass wallpaper fallback, in physical pixels. */
export interface WindowGeometry {
  wx: number;
  wy: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  vx: number;
  vy: number;
  vw: number;
  vh: number;
  scale: number;
  style: number;
  tile: boolean;
}

export interface StudioApi {
  isDesktop: boolean;
  platform: string;
  bootstrap(): Promise<BootstrapData>;
  saveSettings(patch: Partial<BootstrapData["settings"]>): Promise<unknown>;
  openDataDir(): Promise<boolean>;
  openLogsDir(): Promise<boolean>;
  /** Launch the bundled Rust/egui native build (trial). */
  launchRustApp(): Promise<{ ok: boolean; path?: string; message?: string }>;
  lanStatus(): Promise<LanStatus>;
  setLan(payload: { enabled?: boolean; port?: number }): Promise<LanStatus>;
  rotateLanToken(): Promise<LanStatus>;
  systemStats(opts?: { npu?: boolean }): Promise<{ ramTotal: number; ramUsed: number; npu: number | null; appMemoryKB: number; processCount: number }>;
  checkUpdate(): Promise<{ status: string; version?: string | null; message?: string; isUpdateAvailable?: boolean }>;
  installUpdate(): Promise<boolean>;
  onUpdateStatus(cb: (s: { status: string; version?: string; percent?: number; message?: string }) => void): () => void;
  winMinimize(): Promise<boolean>;
  winToggleMaximize(): Promise<boolean>;
  winClose(): Promise<boolean>;
  winState(): Promise<{ maximized: boolean; fullscreen: boolean }>;
  onWinState(cb: (s: { maximized: boolean; fullscreen: boolean }) => void): () => void;
  onWindowPos(cb: (s: WindowGeometry) => void): () => void;
  winPos(): Promise<WindowGeometry | null>;

  list(path: string, options?: Record<string, unknown>): Promise<DirListing>;
  listRoots(roots: string[], options?: Record<string, unknown>): Promise<DirListing>;
  stat(paths: string[]): Promise<FileEntry[]>;
  listApps(force?: boolean): Promise<{ apps: AppEntry[]; folders: AppFolder[]; scannedAt: number; cached: boolean }>;
  appIcon(path: string): Promise<string | null>;
  scanAppFolder(path: string): Promise<{ apps: AppEntry[]; total: number }>;
  removeApp(path: string): Promise<boolean>;
  addApps(paths: string[]): Promise<{ apps: AppEntry[]; total: number }>;
  saveAppFolders(folders: AppFolder[]): Promise<AppFolder[]>;
  drives(): Promise<string[]>;
  diskUsage(path: string): Promise<DiskUsage | null>;
  folderSize(
    path: string,
    options?: { limit?: number; timeBudget?: number; force?: boolean },
  ): Promise<FolderSize | null>;
  pickFolder(title?: string, multiple?: boolean): Promise<string[]>;
  pickFiles(): Promise<string[]>;
  pickSaveFile(title?: string, defaultPath?: string, filters?: { name: string; extensions: string[] }[]): Promise<string | null>;
  writeFile(path: string, data: string): Promise<string>;
  compressZip(paths: string[], dest?: string): Promise<string | null>;
  /** Extract an archive beside itself. Returns the new folder path. */
  extractArchive(path: string): Promise<{ path: string; tool?: string }>;
  /** Open a small always-on-top video/audio player window. `playlist` holds the folder's paths. */
  openMiniPlayer(path: string, kind: "video" | "audio", playlist?: string[]): Promise<boolean>;
  closeMiniPlayer(): Promise<boolean>;
  /** Playlist of the open mini player window (same folder, same media kind). */
  pipPlaylist?(): Promise<string[]>;
  mkdir(parent: string, name: string): Promise<string>;
  saveDropped(destDir: string, name: string, data: string): Promise<string>;
  rename(path: string, newName: string): Promise<string>;
  transfer(paths: string[], destDir: string, mode: "move" | "copy"): Promise<{ ok: boolean; src: string; dest?: string; error?: string }[]>;
  trash(paths: string[]): Promise<{ ok: boolean; path: string; error?: string }[]>;
  deletePaths(paths: string[]): Promise<{ ok: boolean; path: string; error?: string }[]>;
  openPath(path: string): Promise<boolean>;
  /** Start an exe/lnk/msc/bat/cmd with the Windows administrator prompt (UAC). */
  runElevated(path: string): Promise<boolean>;
  openExternal(url: string): Promise<boolean>;
  notify(title: string, body?: string): Promise<boolean>;
  integrationsStatus(): Promise<IntegrationStatus>;
  saveGoogleCredentials(payload: { clientId?: string; clientSecret?: string }): Promise<IntegrationStatus>;
  connectGoogle(payload: { clientId?: string; clientSecret?: string }): Promise<IntegrationStatus>;
  disconnectGoogle(): Promise<IntegrationStatus>;
  saveNotion(payload: { token?: string; clearToken?: boolean; databaseId?: string; databaseName?: string; dateProperty?: string }): Promise<IntegrationStatus>;
  notionDatabases(token?: string): Promise<{ id: string; title: string; url: string }[]>;
  calendarEvents(payload?: { timeMin?: string; timeMax?: string }): Promise<CalendarEventsResult>;
  createShortcut(paths: string[]): Promise<{ ok: boolean; path: string; target: string; error?: string }[]>;
  revealPath(path: string): Promise<boolean>;
  readText(path: string, options?: { max?: number }): Promise<{ text: string; truncated: boolean; size: number }>;
  /** Overwrite a text file in place (UTF-8). */
  writeText(path: string, text: string): Promise<{ size: number; mtime: number }>;
  copyText(text: string): Promise<boolean>;
  /** Desktop wallpaper as a data URL (glass backdrop); null when unreadable. */
  wallpaper(): Promise<string | null>;
  /** Screen behind the window (own window excluded) as a data URL for the unfocused glass backdrop. */
  captureGlass(): Promise<GlassCapture | null>;

  /** Whether FFmpeg is available for fast video/audio clipping and compression. */
  mediaTools(): Promise<{ ffmpeg: boolean }>;
  /** Clip a video to an MP4 file at dest. Returns dest. */
  clipVideo(payload: { path: string; start: number; end: number; dest: string }): Promise<string>;
  /** Clip an audio file at dest. Returns dest. */
  clipAudio(payload: { path: string; start: number; end: number; dest: string }): Promise<string>;
  /** Compress a video toward targetMB at dest. Returns dest. */
  compressVideo(payload: { path: string; targetMB: number; dest: string }): Promise<string>;
  onMediaProgress(cb: (p: { percent: number; msg: string }) => void): () => void;
  clearFsCache(): Promise<boolean>;
  hash(path: string): Promise<string>;

  thumb(path: string, options?: Record<string, unknown>): Promise<{ key: string; path: string; cached: boolean }>;
  folderPreview(path: string, options?: { limit?: number; force?: boolean; px?: number }): Promise<{ key: string; path: string; cached: boolean }[]>;
  clearThumbs(): Promise<{ count: number; bytes: number; dir?: string }>;
  thumbStats(): Promise<{ count: number; bytes: number; dir?: string }>;
  setThumbDir(dir: string): Promise<{ count: number; bytes: number; dir?: string; moved?: number }>;
  openThumbDir(): Promise<boolean>;

  scan(roots?: string[]): Promise<unknown>;
  indexStats(): Promise<{ counts: { kind: string; count: number; size: number }[]; tags: TagCount[]; scanStates: unknown[] }>;
  search(query: SearchQuery): Promise<FileEntry[]>;
  findDuplicates(roots?: string[], minSize?: number): Promise<{ hash: string; size: number; paths: string[]; count: number }[]>;

  saveWorkspace(ws: Workspace): Promise<Workspace[]>;
  deleteWorkspace(id: string): Promise<Workspace[]>;
  reorderWorkspaces(ids: string[]): Promise<Workspace[]>;
  saveSmartView(view: SmartView): Promise<SmartView[]>;
  deleteSmartView(id: string): Promise<SmartView[]>;
  setTag(paths: string[], tag: string, source?: "user" | "ai", confidence?: number): Promise<Record<string, FileTag[]>>;
  removeTag(paths: string[], tag: string, source?: "user" | "ai"): Promise<Record<string, FileTag[]>>;
  tagsFor(paths: string[]): Promise<Record<string, FileTag[]>>;
  listTags(): Promise<TagCount[]>;
  insight(path: string): Promise<{ summary: string; tags: string[]; model: string; confidence: number | null } | null>;

  operations(): Promise<OperationRecord[]>;
  undo(id: string): Promise<unknown>;
  redo(id: string): Promise<unknown>;

  providers(): Promise<ProviderConfig[]>;
  presets(): Promise<BootstrapData["presets"]>;
  saveProvider(config: ProviderConfig, apiKey?: string): Promise<ProviderConfig[]>;
  deleteProvider(id: string): Promise<ProviderConfig[]>;
  testProvider(id: string): Promise<{
    ok: boolean;
    models: string[];
    latencyMs: number;
    capabilities: ProviderConfig["capabilities"];
    inference?: { ok: boolean; latencyMs: number; error: string | null; text: string };
  }>;
  providerModels(id: string): Promise<string[]>;
  chat(payload: {
    messages: Pick<ChatMessage, "role" | "content">[];
    context?: Record<string, unknown>;
    providerId?: string;
  }): Promise<{
    text: string;
    trace: { name: string; args: unknown; result: string }[];
    files: string[];
    actions?: AiAction[];
  }>;
  propose(payload: { root: string; instruction?: string; paths?: string[]; providerId?: string }): Promise<Proposal>;
  analyze(payload: {
    files: { path: string; name: string; size: number; mtime: number; dataUrl?: string; frames?: string[] }[];
    providerId?: string;
  }): Promise<{ results: AiAnalysisResult[]; tags: TagCount[] }>;
  nlSearch(payload: { query: string; roots?: string[]; providerId?: string }): Promise<{
    interpretation: string;
    results: FileEntry[];
    count: number;
    model?: string;
    provider?: string;
  }>;
  executeOrganize(payload: { root: string; operations: OrganizeOperation[]; title?: string }): Promise<{
    results: { ok: boolean; type: string; from?: string; to?: string; path?: string; error?: string; noTrash?: boolean }[];
    okCount: number;
    failCount: number;
    entryId?: string;
  }>;

  fileUrl(path: string): string;
  startDrag(paths: string[]): void;
  pathForFile(file: File): string;
  onOpProgress(cb: (p: OpProgress) => void): () => void;
  onIndexProgress(cb: (p: { root?: string; indexed?: number; dirs?: number; done?: boolean }) => void): () => void;
  onAiProgress(cb: (p: { index?: number; total?: number; file?: string; provider?: string; model?: string }) => void): () => void;
  onDuplicateProgress(cb: (p: { processed: number; total: number }) => void): () => void;
}

declare global {
  interface Window {
    api?: StudioApi;
  }
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const mockModule = () => import("./mock");

export const isDesktop = typeof window !== "undefined" && Boolean(window.api);

let apiImpl: StudioApi | null = null;

export async function getApi(): Promise<StudioApi> {
  if (apiImpl) return apiImpl;
  if (window.api) {
    apiImpl = window.api;
  } else {
    const { createMockApi } = await mockModule();
    apiImpl = createMockApi();
  }
  return apiImpl;
}

/** Synchronous accessor used after the app has bootstrapped. */
export function api(): StudioApi {
  if (!apiImpl) throw new Error("API not ready");
  return apiImpl;
}

export function setApi(next: StudioApi) {
  apiImpl = next;
}

export const DEMO_BADGE = !isDesktop;

export type { FileKind };
