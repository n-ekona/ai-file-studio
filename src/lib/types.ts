export type FileKind =
  | "folder" | "image" | "video" | "audio" | "model3d"
  | "document" | "code" | "archive" | "other";

export interface FileEntry {
  path: string;
  name: string;
  ext: string;
  isDir: boolean;
  kind: FileKind;
  size: number;
  mtime: number;
  ctime: number;
  root?: string;
  /** 1-based duplicate group number, set only in the duplicates view. */
  dupGroup?: number;
  error?: string;
  aiSummary?: string | null;
  aiConfidence?: number | null;
}

export interface FileTag {
  tag: string;
  source: "user" | "ai";
  confidence?: number | null;
}

export interface Workspace {
  id: string;
  name: string;
  icon: string;
  color: string;
  roots: string[];
  createdAt?: number;
}

export interface SearchQuery {
  text?: string;
  kinds?: FileKind[];
  exts?: string[];
  tags?: string[];
  minSize?: number;
  maxSize?: number;
  modifiedAfter?: number;
  modifiedBefore?: number;
  roots?: string[];
  orderBy?: "mtime" | "size" | "name" | "mtime_asc";
  limit?: number;
  untagged?: boolean;
  hasInsight?: boolean;
}

export interface SmartView {
  id: string;
  name: string;
  icon: string;
  query: SearchQuery;
}

export interface ProviderConfig {
  id: string;
  name: string;
  presetId?: string;
  endpoint: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  /** Optional transcription model for /audio/transcriptions (e.g. Whisper on Lemonade). */
  audioModel?: string;
  local: boolean;
  requiresKey?: boolean;
  hasKey?: boolean;
  capabilities?: ProviderCapabilities;
}

export interface ProviderCapabilities {
  text: boolean;
  vision: boolean;
  audio: boolean;
  json: boolean;
  tools: boolean;
  embedding?: boolean;
}

export interface ProviderPreset {
  id: string;
  label: string;
  endpoint: string;
  local: boolean;
  requiresKey: boolean;
  hint: string;
  docs?: string;
}

export interface OperationRecord {
  id: string;
  at: number;
  kind: string;
  title: string;
  detail: string;
  undone: boolean;
  undo?: { steps: unknown[]; createdFolders: string[]; note?: string } | null;
}

export interface OrganizeOperation {
  type: "create_folder" | "move" | "copy" | "rename" | "trash" | "delete";
  source?: string;
  destination?: string;
  reason?: string;
  confidence?: number;
}

/** A file operation the AI prepared in chat. Nothing is applied until the user approves it. */
export interface AiAction {
  type: "move" | "copy" | "create_folder" | "rename" | "trash";
  source?: string;
  destination?: string;
  reason?: string;
}

export interface ProposalGroup {
  name: string;
  description?: string;
  count?: number;
}

export interface Proposal {
  id: string;
  root: string;
  summary: string;
  analysis?: { total?: number; byKind?: Record<string, number> } | null;
  groups: ProposalGroup[];
  operations: OrganizeOperation[];
  unclassified: string[];
  rejected?: { reason: string; op: unknown }[];
  files?: { path: string; name: string; kind: FileKind; size: number }[];
  model?: string;
  provider?: string;
  local?: boolean;
  elapsedMs?: number;
  createdAt: number;
  allowedRoots?: string[];
}

export interface AiAnalysisResult {
  path: string;
  ok: boolean;
  summary?: string;
  category?: string | null;
  tags?: string[];
  text?: string;
  transcript?: string;
  confidence?: number;
  multimodal?: boolean;
  model?: string;
  provider?: string;
  error?: string;
}

export interface TagCount {
  tag: string;
  count: number;
  ai: number;
}

export interface DirListing {
  path?: string;
  parent?: string | null;
  total: number;
  offset: number;
  entries: FileEntry[];
  hasMore: boolean;
  roots?: string[];
}

export interface AppSettings {
  theme: "dark" | "light" | "glass";
  /** リキッドグラス: ぼかし（px） */
  glassBlur: number;
  /** リキッドグラス: 明るさ（%） */
  glassBrightness: number;
  /** リキッドグラス: 光沢（%） */
  glassShine: number;
  /** リキッドグラス: 背景の透明度（%）。100 でガラスの膜を消す */
  glassClear: number;
  thumbSize: number;
  viewMode: "grid" | "list" | "details";
  sort: string;
  order: "asc" | "desc";
  sidebarWidth: number;
  /** 左サイドバーを表示するか */
  sidebarOpen: boolean;
  previewWidth: number;
  previewOpen: boolean;
  allowedRoots: string[];
  excludedRoots: string[];
  privacyNoticeAccepted: boolean;
  autoIndex: boolean;
  scanLimit: number;
  showHidden: boolean;
  accentKind: string;
  pinnedPaths: string[];
  onboarded: boolean;
  providerOrder: string[];
  /** サムネイルキャッシュの保存先（空ならデータフォルダ内の thumbnails） */
  thumbCacheDir: string;
  /** iOSアプリ用のLAN API */
  lanEnabled: boolean;
  lanPort: number;
  lanToken: string;
  /** デスクトップ通知（圧縮完了・更新・アプリ起動など） */
  notifications: boolean;
  /** アプリを開いたときの通知（何を開いたか）を表示するか */
  openNotifications: boolean;
  /** リスト・詳細表示の1行の幅（px）。0 で全幅 */
  listRowWidth: number;
}

export interface CalendarEvent {
  id: string;
  source: "google" | "notion";
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  url: string;
  description: string;
}

export interface CalendarSourceStatus {
  ok: boolean;
  configured: boolean;
  error: string;
}

export interface CalendarEventsResult {
  events: CalendarEvent[];
  sources: { google: CalendarSourceStatus; notion: CalendarSourceStatus };
}

export interface IntegrationStatus {
  secure: boolean;
  google: { clientId: string; clientSecretSet: boolean; connected: boolean };
  notion: { tokenSet: boolean; databaseId: string; databaseName: string; dateProperty: string };
}

export interface LanStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  token: string;
  urls: string[];
  error: string;
}

export interface BootstrapData {
  platform: string;
  version: string;
  iconPath?: string | null;
  home: string;
  drives: string[];
  dataDir: string;
  workspaces: Workspace[];
  smartViews: SmartView[];
  providers: ProviderConfig[];
  presets: ProviderPreset[];
  settings: AppSettings;
  tags: TagCount[];
  operations: OperationRecord[];
  scanStates: { root: string; at: number; files: number }[];
  thumbStats: { count: number; bytes: number; dir?: string };
  credentialStorage: string;
}

export interface ChatTraceStep {
  name: string;
  args: unknown;
  result: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  trace?: ChatTraceStep[];
  files?: string[];
  error?: boolean;
  pending?: boolean;
  meta?: string;
  /** File operations the AI queued for approval in this reply. */
  actions?: AiAction[];
  actionState?: "pending" | "running" | "done" | "dismissed";
  operationId?: string;
  actionUndone?: boolean;
  actionError?: string;
}

/** A folder the user makes in the app list to group apps. */
export interface AppFolder {
  id: string;
  name: string;
  paths: string[];
}

/** One row of the app launcher: an .exe file or a Start-menu shortcut. */
export interface AppEntry {
  id: string;
  path: string;
  name: string;
  dir: string;
  ext: string;
  size: number;
  mtime: number;
  shortcut: boolean;
  manual?: boolean;
}

export interface ViewState {
  kind: "folder" | "workspace" | "smart" | "tag" | "search" | "duplicates" | "virtual" | "apps" | "calendar";
  path?: string;
  roots?: string[];
  id?: string;
  tag?: string;
  query?: SearchQuery;
  label: string;
  virtualFolderId?: string;
  virtualWorkspaceId?: string;
  /** AI-generated result set (rendered from a list of paths instead of a listing). */
  paths?: string[];
}

export type VirtualFolderMode = "kind" | "roots";

export interface VirtualFolder {
  id: string;
  name: string;
  icon: string;
  color: string;
  mode: VirtualFolderMode;
  kinds?: FileKind[];
  roots?: string[];
}

export interface ScanProgress {
  root?: string;
  indexed?: number;
  dirs?: number;
  done?: boolean;
}

export interface AiProgress {
  index?: number;
  total?: number;
  file?: string;
  provider?: string;
  model?: string;
}
