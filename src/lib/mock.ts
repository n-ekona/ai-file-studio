// Browser demo backend. Used when the renderer runs outside Electron (preview / design
// review). It mirrors the desktop API shape with an in-memory virtual file system so the
// UI is fully explorable; real filesystem access is desktop-only.
import type { StudioApi } from "./bridge";
import type {
  AiAnalysisResult, BootstrapData, DirListing, FileEntry, FileTag, OperationRecord,
  Proposal, ProviderConfig, SearchQuery, SmartView, TagCount, Workspace,
} from "./types";

const now = Date.now();
const day = 86_400_000;
const DEMO_ROOT = "C:\\Users\\Creator";
const ROOT_PROJECTS = `${DEMO_ROOT}\\Projects`;
const ROOT_ASSETS = "L:\\Assets";
const ROOT_SCHOOL = "D:\\School";
const ROOT_NAS = "\\\\NAS\\Share";

type DemoFile = { name: string; size: number; ageDays: number; kind: FileEntry["kind"] };

const files = (spec: [string, number, number, FileEntry["kind"]][]): DemoFile[] =>
  spec.map(([name, size, ageDays, kind]) => ({ name, size, ageDays, kind }));

const TREE: Record<string, DemoFile[]> = {
  [DEMO_ROOT]: files([
    ["Projects", 0, 1, "folder"],
    ["Downloads", 0, 0, "folder"],
    ["Desktop", 0, 2, "folder"],
    ["Videos", 0, 3, "folder"],
  ]),
  [`${DEMO_ROOT}\\Downloads`]: files([
    ["IMG_29384.png", 6_240_000, 0, "image"],
    ["final_final2.mp4", 842_000_000, 0, "video"],
    ["voice_memo_01.m4a", 4_200_000, 1, "audio"],
    ["screenshot_2026-11-27.png", 2_100_000, 1, "image"],
    ["reference_sheet.pdf", 3_800_000, 2, "document"],
    ["dataset_export.zip", 128_000_000, 4, "archive"],
    ["unknown_file", 84_000, 6, "other"],
    ["robot_v3.glb", 48_000_000, 7, "model3d"],
    ["notes.md", 3_200, 8, "code"],
    ["music_sketch.wav", 62_000_000, 9, "audio"],
  ]),
  [`${DEMO_ROOT}\\Desktop`]: files([
    ["todo.txt", 1_200, 0, "document"],
    ["client_logo.png", 1_400_000, 5, "image"],
    ["render_test.mov", 380_000_000, 6, "video"],
  ]),
  [`${DEMO_ROOT}\\Videos`]: files([
    ["2026_showreel_draft.mp4", 2_140_000_000, 3, "video"],
    ["screen_recording_01.mp4", 640_000_000, 8, "video"],
    ["tutorial_part1.mkv", 1_120_000_000, 24, "video"],
  ]),
  [ROOT_PROJECTS]: [
    ...files([
      ["01_YouTube", 0, 2, "folder"],
      ["02_Blender", 0, 4, "folder"],
      ["03_ClientWork", 0, 8, "folder"],
      ["04_Archive", 0, 40, "folder"],
    ]),
  ],
  [`${ROOT_PROJECTS}\\01_YouTube`]: [
    ...files([
      ["edit_v12_final.mp4", 3_402_119_000, 1, "video"],
      ["edit_v11.mp4", 3_120_400_000, 4, "video"],
      ["thumbnail_A.png", 4_820_000, 1, "image"],
      ["thumbnail_B.png", 5_110_000, 1, "image"],
      ["voiceover_main.wav", 182_400_000, 2, "audio"],
      ["bgm_summer.mp3", 7_840_000, 9, "audio"],
      ["script_final.md", 18_400, 2, "code"],
      ["素材", 0, 6, "folder"],
    ]),
    ...files(
      Array.from({ length: 42 }, (_, i) => [
        `render_${String(i + 1).padStart(3, "0")}.png`,
        2_400_000 + i * 91_000,
        3 + (i % 12),
        "image" as const,
      ]),
    ),
  ],
  [`${ROOT_PROJECTS}\\02_Blender`]: [
    ...files([
      ["robot_hero.blend", 148_200_000, 3, "model3d"],
      ["robot_hero.glb", 22_400_000, 3, "model3d"],
      ["scene_layout.blend", 96_400_000, 11, "model3d"],
      ["hdri_studio.exr", 64_000_000, 20, "image"],
      ["geometry_nodes_notes.md", 12_400, 5, "code"],
      ["reference_sheet.pdf", 8_220_000, 12, "document"],
    ]),
    ...files(
      Array.from({ length: 18 }, (_, i) => [
        `turntable_${i + 1}.mp4`,
        18_400_000 + i * 1_200_000,
        7 + i,
        "video" as const,
      ]),
    ),
  ],
  [`${ROOT_PROJECTS}\\03_ClientWork`]: files([
    ["contract_2026.pdf", 1_240_000, 15, "document"],
    ["logo_final.ai", 12_800_000, 22, "image"],
    ["invoice_nov.xlsx", 84_000, 3, "document"],
    ["meeting_notes.txt", 6_400, 2, "document"],
  ]),
  [`${ROOT_PROJECTS}\\04_Archive`]: files([
    ["2019_showreel.mp4", 812_000_000, 900, "video"],
    ["old_website.zip", 42_000_000, 720, "archive"],
  ]),
  [`${ROOT_PROJECTS}\\01_YouTube\\素材`]: [
    ...files([
      ["drone_shot_01.mp4", 1_240_000_000, 6, "video"],
      ["drone_shot_02.mp4", 1_980_000_000, 6, "video"],
      ["studio_light_01.jpg", 8_200_000, 8, "image"],
      ["studio_light_02.jpg", 9_100_000, 8, "image"],
      ["whoosh_01.wav", 2_400_000, 6, "audio"],
      ["whoosh_02.wav", 2_100_000, 6, "audio"],
    ]),
  ],
  [ROOT_ASSETS]: [
    ...files([
      ["Video", 0, 12, "folder"],
      ["Audio", 0, 12, "folder"],
      ["Images", 0, 12, "folder"],
      ["Textures", 0, 30, "folder"],
    ]),
  ],
  [`${ROOT_ASSETS}\\Video`]: files(
    Array.from({ length: 34 }, (_, i) => [
      `broll_${String(i + 1).padStart(2, "0")}.mov`,
      420_000_000 + i * 18_000_000,
      10 + i,
      "video" as const,
    ]),
  ),
  [`${ROOT_ASSETS}\\Audio`]: files(
    Array.from({ length: 26 }, (_, i) => [
      `sfx_${String(i + 1).padStart(2, "0")}.wav`,
      1_800_000 + i * 420_000,
      14 + i,
      "audio" as const,
    ]),
  ),
  [`${ROOT_ASSETS}\\Images`]: files(
    Array.from({ length: 58 }, (_, i) => [
      `texture_${String(i + 1).padStart(3, "0")}.jpg`,
      3_400_000 + i * 120_000,
      20 + (i % 30),
      "image" as const,
    ]),
  ),
  [`${ROOT_ASSETS}\\Textures`]: files([
    ["metal_brushed_4k.exr", 128_000_000, 42, "image"],
    ["fabric_linen_4k.exr", 112_000_000, 42, "image"],
  ]),
  [ROOT_SCHOOL]: files([
    ["Lectures", 0, 5, "folder"],
    ["Assignments", 0, 5, "folder"],
  ]),
  [`${ROOT_SCHOOL}\\Lectures`]: files(
    Array.from({ length: 12 }, (_, i) => [
      `lecture_${String(i + 1).padStart(2, "0")}.pdf`,
      4_200_000 + i * 210_000,
      30 + i * 7,
      "document" as const,
    ]),
  ),
  [`${ROOT_SCHOOL}\\Assignments`]: files([
    ["report_final.docx", 1_820_000, 6, "document"],
    ["report_draft.docx", 1_410_000, 12, "document"],
    ["dataset.csv", 22_400_000, 6, "document"],
  ]),
  [ROOT_NAS]: files([
    ["Materials", 0, 60, "folder"],
    ["Deliveries", 0, 60, "folder"],
  ]),
  [`${ROOT_NAS}\\Materials`]: files(
    Array.from({ length: 21 }, (_, i) => [
      `stock_${String(i + 1).padStart(2, "0")}.mp4`,
      620_000_000 + i * 40_000_000,
      45 + i,
      "video" as const,
    ]),
  ),
  [`${ROOT_NAS}\\Deliveries`]: files([
    ["clientA_final_master.mov", 8_400_000_000, 20, "video"],
    ["clientB_final_master.mov", 6_100_000_000, 34, "video"],
  ]),
};

const fileName = (p: string) => p.split(/[\\/]/).pop() || p;

function pathFor(base: string, name: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  return `${base.replace(/[\\/]+$/, "")}${sep}${name}`;
}

function kindOfName(name: string): FileEntry["kind"] {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "gif", "exr", "bmp", "svg", "ai", "psd", "clip", "kra"].includes(ext)) return "image";
  if (["mp4", "mov", "mkv", "webm", "avi"].includes(ext)) return "video";
  if (["wav", "mp3", "flac", "m4a", "ogg"].includes(ext)) return "audio";
  if (["blend", "glb", "gltf", "obj", "fbx", "stl"].includes(ext)) return "model3d";
  if (["pdf", "docx", "xlsx", "csv", "txt"].includes(ext)) return "document";
  if (["md", "js", "ts", "json", "py", "html", "css"].includes(ext)) return "code";
  if (["zip", "rar", "7z"].includes(ext)) return "archive";
  return "other";
}

function makeEntry(dir: string, f: DemoFile, index: number): FileEntry {
  const isDir = f.kind === "folder";
  return {
    path: pathFor(dir, f.name),
    name: f.name,
    ext: isDir ? "" : f.name.split(".").pop()?.toLowerCase() || "",
    isDir,
    kind: isDir ? "folder" : f.kind || kindOfName(f.name),
    size: f.size,
    mtime: now - f.ageDays * day - index * 1000,
    ctime: now - (f.ageDays + 30) * day,
    root: dir,
  };
}

const gradientFor = (seed: string) => {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return `hsl(${h} 55% 48%)`;
};

function svgData(label: string, seed: string, sub = "") {
  const hue = gradientFor(seed);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${hue}" stop-opacity="0.85"/>
      <stop offset="1" stop-color="#141821" stop-opacity="0.95"/>
    </linearGradient></defs>
    <rect width="320" height="320" fill="url(#g)"/>
    <text x="24" y="288" font-family="Segoe UI, sans-serif" font-size="22" fill="#ffffff" opacity="0.9">${label.replace(/[<&>]/g, "")}</text>
    ${sub ? `<text x="24" y="256" font-family="Segoe UI, sans-serif" font-size="14" fill="#ffffff" opacity="0.55">${sub}</text>` : ""}
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createMockApi(): StudioApi {
  const workspaces: Workspace[] = [
    { id: "ws_youtube", name: "YouTube制作", icon: "🎬", color: "#7c9cff", roots: [`${ROOT_PROJECTS}\\01_YouTube`, `${ROOT_ASSETS}\\Video`, `${ROOT_ASSETS}\\Audio`, `${ROOT_NAS}\\Materials`] },
    { id: "ws_blender", name: "Blender / 3DCG", icon: "🧊", color: "#ff9f5a", roots: [`${ROOT_PROJECTS}\\02_Blender`, `${ROOT_ASSETS}\\Textures`] },
    { id: "ws_school", name: "学校", icon: "🎓", color: "#5ad1a5", roots: [ROOT_SCHOOL] },
    { id: "ws_client", name: "クライアントワーク", icon: "💼", color: "#c98bff", roots: [`${ROOT_PROJECTS}\\03_ClientWork`, `${ROOT_NAS}\\Deliveries`] },
  ];

  const smartViews: SmartView[] = [
    { id: "sv_today", name: "今日変更されたファイル", icon: "🕒", query: { modifiedAfter: now - day } },
    { id: "sv_big", name: "1GB以上の大容量ファイル", icon: "💾", query: { minSize: 1024 ** 3, orderBy: "size" } },
    { id: "sv_video", name: "動画だけ", icon: "🎞", query: { kinds: ["video"] } },
    { id: "sv_audio", name: "音声素材", icon: "🎧", query: { kinds: ["audio"] } },
    { id: "sv_image", name: "画像だけ", icon: "🖼", query: { kinds: ["image"] } },
    { id: "sv_unorg", name: "未整理ファイル（タグなし）", icon: "❓", query: { untagged: true } },
  ];

  const tagStore = new Map<string, FileTag[]>();
  let operations: OperationRecord[] = [
    {
      id: "op_demo",
      at: now - 3 * 3600_000,
      kind: "ai",
      title: "AI整理（デモ）",
      detail: JSON.stringify({ moved: 12, folders: 4, renamed: 0, trashed: 0, failed: 0 }),
      undone: false,
      undo: { steps: [], createdFolders: [] },
    },
  ];

  const providers: ProviderConfig[] = [
    {
      id: "lemonade",
      name: "Lemonade (Local)",
      presetId: "lemonade",
      endpoint: "http://127.0.0.1:13305/api/v1",
      model: "Qwen3-4B-Instruct-GGUF",
      temperature: 0.2,
      maxTokens: 2048,
      local: true,
      hasKey: false,
      capabilities: { text: true, vision: false, audio: false, json: true, tools: true },
    },
  ];

  const settings: BootstrapData["settings"] = {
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
    allowedRoots: [ROOT_PROJECTS, ROOT_ASSETS],
    excludedRoots: [],
    privacyNoticeAccepted: true,
    autoIndex: false,
    scanLimit: 200000,
    showHidden: false,
    accentKind: "all",
    pinnedPaths: [],
    onboarded: true,
    providerOrder: ["lemonade"],
    thumbCacheDir: "",
    lanEnabled: false,
    lanPort: 47831,
    lanToken: "",
    notifications: true,
    listRowWidth: 0,
  };

  const allEntries = (): FileEntry[] => {
    const out: FileEntry[] = [];
    for (const [dir, list] of Object.entries(TREE)) {
      list.forEach((f, i) => out.push(makeEntry(dir, f, i)));
    }
    return out;
  };

  const listing = (dir: string, offset = 0, limit = 600): DirListing => {
    const list = TREE[dir];
    if (!list) throw new Error(`フォルダが見つかりません（デモ環境）: ${dir}`);
    const entries = list.map((f, i) => makeEntry(dir, f, i));
    const slice = entries.slice(offset, offset + limit);
    const parentIdx = dir.lastIndexOf("\\");
    return {
      path: dir,
      parent: parentIdx > 3 ? dir.slice(0, parentIdx) : null,
      total: entries.length,
      offset,
      entries: slice,
      hasMore: offset + slice.length < entries.length,
    };
  };

  const rootOfKnown = (p: string) => {
    const dir = p.slice(0, Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/")));
    return dir;
  };

  const searchMemory = (query: SearchQuery): FileEntry[] => {
    let rows = allEntries();
    if (query.text) {
      const t = query.text.toLowerCase();
      rows = rows.filter((r) => r.name.toLowerCase().includes(t) || r.path.toLowerCase().includes(t) || r.aiSummary?.toLowerCase().includes(t));
    }
    if (query.kinds?.length) rows = rows.filter((r) => query.kinds!.includes(r.kind));
    if (query.minSize) rows = rows.filter((r) => r.size >= query.minSize!);
    if (query.maxSize) rows = rows.filter((r) => r.size <= query.maxSize!);
    if (query.modifiedAfter) rows = rows.filter((r) => r.mtime >= query.modifiedAfter!);
    if (query.roots?.length) {
      rows = rows.filter((r) => query.roots!.some((root) => r.path.toLowerCase().startsWith(root.toLowerCase())));
    }
    if (query.tags?.length) {
      rows = rows.filter((r) => (tagStore.get(r.path) || []).some((t) => query.tags!.includes(t.tag)));
    }
    if (query.untagged) rows = rows.filter((r) => !(tagStore.get(r.path) || []).length);
    if (query.orderBy === "size") rows.sort((a, b) => b.size - a.size);
    else if (query.orderBy === "name") rows.sort((a, b) => a.name.localeCompare(b.name));
    else rows.sort((a, b) => b.mtime - a.mtime);
    return rows.slice(0, query.limit || 2000);
  };

  const notAvailable = (what: string) => async (): Promise<never> => {
    throw new Error(`${what} はデスクトップ版（Electron）でのみ利用できます。`);
  };

  const api: StudioApi = {
    isDesktop: false,
    platform: "browser",
    async listApps() {
      return { apps: [], folders: [], scannedAt: 0, cached: false };
    },
    async appIcon() {
      return null;
    },
    async scanAppFolder(_path) {
      throw new Error("アプリの追加はデスクトップ版でのみ利用できます。");
    },
    async removeApp(_path) {
      return false;
    },
    async addApps(_paths) {
      return { apps: [], total: 0 };
    },
    async createShortcut(_paths) {
      throw new Error("ショートカットの作成はデスクトップ版でのみ利用できます。");
    },
    async saveAppFolders(folders) {
      return folders;
    },
    async bootstrap() {
      const data: BootstrapData = {
        platform: "browser",
        version: "0.1.0-demo",
        home: DEMO_ROOT,
        drives: ["C:\\", "D:\\", "L:\\", ROOT_NAS],
        dataDir: "(デモ)",
        workspaces,
        smartViews,
        providers,
        presets: [
          { id: "lemonade", label: "Lemonade (Local)", endpoint: "http://127.0.0.1:13305/api/v1", local: true, requiresKey: false, hint: "AMD Lemonade Server（既定ポート 13305）" },
          { id: "ollama", label: "Ollama (Local)", endpoint: "http://127.0.0.1:11434/v1", local: true, requiresKey: false, hint: "ollama serve" },
          { id: "lmstudio", label: "LM Studio (Local)", endpoint: "http://127.0.0.1:1234/v1", local: true, requiresKey: false, hint: "LM Studio ローカルサーバー" },
          { id: "openai", label: "OpenAI", endpoint: "https://api.openai.com/v1", local: false, requiresKey: true, hint: "データは外部へ送信されます" },
          { id: "custom", label: "OpenAI互換API（任意）", endpoint: "", local: false, requiresKey: false, hint: "任意のOpenAI互換エンドポイント" },
        ],
        settings,
        tags: [],
        operations,
        scanStates: [],
        thumbStats: { count: 128, bytes: 4_200_000, dir: "(デモ)" },
        credentialStorage: "unavailable",
      };
      return data;
    },
    async saveSettings(patch) {
      Object.assign(settings, patch);
      return settings;
    },
    async winMinimize() {
      return false;
    },
    async winToggleMaximize() {
      return false;
    },
    async winClose() {
      return false;
    },
    async winState() {
      return { maximized: false, fullscreen: false };
    },
    async systemStats() {
      return { ramTotal: 32 * 1024 ** 3, ramUsed: 8 * 1024 ** 3, npu: 33.4, appMemoryKB: 420 * 1024, processCount: 4 };
    },
    async checkUpdate() {
      return { status: "dev", message: "デモモードでは更新チェックは無効です" };
    },
    async installUpdate() {
      return true;
    },
    onUpdateStatus() {
      return () => {};
    },
    onOpProgress() {
      return () => {};
    },
    onWinState() {
      return () => {};
    },
    onWindowPos() {
      return () => {};
    },

    async openDataDir() {
      return true;
    },
    async list(path, options) {
      const opts = (options || {}) as { offset?: number; limit?: number };
      return listing(path, opts.offset ?? 0, opts.limit ?? 600);
    },
    async listRoots(roots, options) {
      const opts = (options || {}) as { offset?: number; limit?: number };
      const merged: FileEntry[] = [];
      for (const root of roots) {
        try {
          merged.push(...listing(root, 0, 5000).entries);
        } catch {
          /* ignore missing demo root */
        }
      }
      merged.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, "ja"));
      const offset = opts.offset ?? 0;
      const limit = opts.limit ?? 600;
      return {
        total: merged.length,
        offset,
        entries: merged.slice(offset, offset + limit),
        hasMore: offset + limit < merged.length,
        roots,
      };
    },
    async stat(paths) {
      return paths.map((p) => {
        const dir = rootOfKnown(p);
        const list = TREE[dir] || [];
        const f = list.find((x) => pathFor(dir, x.name) === p);
        return makeEntry(dir, f || { name: fileName(p), size: 1_200_000, ageDays: 10, kind: kindOfName(p) }, 0);
      });
    },
    async drives() {
      return ["C:\\", "D:\\", "L:\\", ROOT_NAS];
    },
    async diskUsage(path: string) {
      const total = 1_000_000_000_000;
      const used = path.startsWith("C") ? total * 0.62 : path.startsWith("D") ? total * 0.31 : total * 0.78;
      return { path, total, used, free: total - used };
    },
    async folderSize(path: string) {
      return { path, bytes: 4200 * 1024 * 1024 + path.length * 9 * 1024 * 1024, files: 180 + path.length, dirs: 14, complete: true };
    },
    async pickFolder() {
      return [];
    },
    async pickFiles() {
      return [];
    },
    async pickSaveFile() {
      return null;
    },
    async writeFile() {
      return "";
    },
    async compressZip() {
      return null;
    },
    async extractArchive() {
      throw new Error("展開はデスクトップ版で利用できます");
    },
    async openMiniPlayer() {
      return false;
    },
    async closeMiniPlayer() {
      return false;
    },
    async pipPlaylist() {
      return [];
    },
    async mkdir(parent, name) {
      TREE[parent] ||= [];
      TREE[parent].push({ name, size: 0, ageDays: 0, kind: "folder" });
      TREE[pathFor(parent, name)] = [];
      return pathFor(parent, name);
    },
    async rename(path, newName) {
      return pathFor(rootOfKnown(path), newName);
    },
    async transfer() {
      throw new Error("この操作はデスクトップ版でのみ利用できます。");
    },
    async trash() {
      throw new Error("この操作はデスクトップ版でのみ利用できます。");
    },
    async deletePaths() {
      throw new Error("この操作はデスクトップ版でのみ利用できます。");
    },
    async openPath() {
      return true;
    },
    async runElevated() {
      return true;
    },
    async openExternal() {
      return true;
    },
    async notify() {
      return true;
    },
    async integrationsStatus() {
      return {
        secure: false,
        google: { clientId: "", clientSecretSet: false, connected: false },
        notion: { tokenSet: false, databaseId: "", databaseName: "", dateProperty: "" },
      };
    },
    async saveGoogleCredentials() {
      return this.integrationsStatus();
    },
    async connectGoogle() {
      throw new Error("Google カレンダーの連携はデスクトップ版で利用できます");
    },
    async disconnectGoogle() {
      return this.integrationsStatus();
    },
    async saveNotion() {
      return this.integrationsStatus();
    },
    async notionDatabases() {
      throw new Error("Notion の連携はデスクトップ版で利用できます");
    },
    async calendarEvents() {
      return {
        events: [],
        sources: {
          google: { ok: false, configured: false, error: "" },
          notion: { ok: false, configured: false, error: "" },
        },
      };
    },
    async revealPath() {
      return true;
    },
    async readText(path) {
      const body = `# ${fileName(path)}\n\nこれはデモ用のテキストプレビューです。\nデスクトップ版では実際のファイル内容が表示されます。\n\n- path: ${path}\n- 生成日時: ${new Date().toISOString()}\n`;
      return { text: body, truncated: false, size: body.length };
    },
    async writeText(_path, text) {
      return { size: text.length, mtime: Date.now() };
    },
    async hash() {
      return "demo-hash";
    },
    async clearFsCache() {
      return true;
    },
    async winPos() {
      return { wx: 0, wy: 0, dx: 0, dy: 0, dw: 1280, dh: 800, vx: 0, vy: 0, vw: 1280, vh: 800, scale: 1, style: 10, tile: false };
    },
    async wallpaper() {
      return null;
    },
    async captureGlass() {
      return null;
    },
    async mediaTools() {
      return { ffmpeg: false };
    },
    async clipVideo() {
      throw new Error("デスクトップ版で利用できます");
    },
    async clipAudio() {
      throw new Error("デスクトップ版で利用できます");
    },
    async compressVideo() {
      throw new Error("デスクトップ版で利用できます");
    },
    onMediaProgress() {
      return () => {};
    },
    async copyText(text) {
      try {
        await navigator.clipboard?.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
    async thumb(path) {
      return { key: "demo", path, cached: true };
    },
    async folderPreview() {
      return [];
    },
    async clearThumbs() {
      return { count: 0, bytes: 0, dir: "(デモ)" };
    },
    async thumbStats() {
      return { count: 0, bytes: 0, dir: "(デモ)" };
    },
    async setThumbDir() {
      return { count: 0, bytes: 0, dir: "(デモ)", moved: 0 };
    },
    async openThumbDir() {
      return true;
    },
    async openLogsDir() {
      return true;
    },
    async launchRustApp() {
      return { ok: false, message: "Rust版はデスクトップ版で利用できます" };
    },
    async lanStatus() {
      return { enabled: false, running: false, port: 47831, token: "", urls: [], error: "" };
    },
    async setLan() {
      return this.lanStatus();
    },
    async rotateLanToken() {
      return this.lanStatus();
    },
    scan: notAvailable("インデックス作成"),
    async indexStats() {
      const counts = new Map<string, { count: number; size: number }>();
      for (const e of allEntries()) {
        const cur = counts.get(e.kind) || { count: 0, size: 0 };
        cur.count++;
        cur.size += e.size;
        counts.set(e.kind, cur);
      }
      return {
        counts: [...counts.entries()].map(([kind, v]) => ({ kind, ...v })),
        tags: [...tagStore.entries()].flatMap(([, tags]) => tags.map((t) => ({ tag: t.tag, count: 1, ai: t.source === "ai" ? 1 : 0 }))),
        scanStates: [],
      };
    },
    async search(query) {
      return searchMemory(query);
    },
    async findDuplicates() {
      return [
        { hash: "demo1", size: 3_402_119_000, paths: [`${ROOT_PROJECTS}\\01_YouTube\\edit_v12_final.mp4`, `${ROOT_PROJECTS}\\01_YouTube\\edit_v11.mp4`], count: 2 },
      ];
    },
    async saveWorkspace(ws) {
      const i = workspaces.findIndex((w) => w.id === ws.id);
      if (i >= 0) workspaces[i] = ws;
      else workspaces.push(ws);
      return [...workspaces];
    },
    async deleteWorkspace(id) {
      const i = workspaces.findIndex((w) => w.id === id);
      if (i >= 0) workspaces.splice(i, 1);
      return [...workspaces];
    },
    async reorderWorkspaces(ids) {
      const byId = new Map(workspaces.map((w) => [w.id, w]));
      const next = ids.map((id) => byId.get(id)).filter(Boolean) as typeof workspaces;
      workspaces.splice(0, workspaces.length, ...next);
      return [...workspaces];
    },
    async saveSmartView(v) {
      const i = smartViews.findIndex((s) => s.id === v.id);
      if (i >= 0) smartViews[i] = v;
      else smartViews.push(v);
      return [...smartViews];
    },
    async deleteSmartView(id) {
      const i = smartViews.findIndex((s) => s.id === id);
      if (i >= 0) smartViews.splice(i, 1);
      return [...smartViews];
    },
    async setTag(paths, tag, source = "user", confidence) {
      for (const p of paths) {
        const list = tagStore.get(p) || [];
        if (!list.some((t) => t.tag === tag)) list.push({ tag, source, confidence });
        tagStore.set(p, list);
      }
      return Object.fromEntries(paths.map((p) => [p, tagStore.get(p) || []]));
    },
    async removeTag(paths, tag) {
      for (const p of paths) {
        tagStore.set(p, (tagStore.get(p) || []).filter((t) => t.tag !== tag));
      }
      return Object.fromEntries(paths.map((p) => [p, tagStore.get(p) || []]));
    },
    async tagsFor(paths) {
      return Object.fromEntries(paths.map((p) => [p, tagStore.get(p) || []]));
    },
    async listTags(): Promise<TagCount[]> {
      const counts = new Map<string, TagCount>();
      for (const tags of tagStore.values()) {
        for (const t of tags) {
          const cur = counts.get(t.tag) || { tag: t.tag, count: 0, ai: 0 };
          cur.count++;
          if (t.source === "ai") cur.ai++;
          counts.set(t.tag, cur);
        }
      }
      return [...counts.values()].sort((a, b) => b.count - a.count);
    },
    async insight() {
      return null;
    },
    async operations() {
      return operations;
    },
    async undo(id) {
      operations = operations.map((o) => (o.id === id ? { ...o, undone: true } : o));
      return { undone: 0, steps: [] };
    },
    async redo(id) {
      operations = operations.map((o) => (o.id === id ? { ...o, undone: false } : o));
      return { redone: 0 };
    },
    async providers() {
      return providers;
    },
    async presets() {
      return (await api.bootstrap()).presets;
    },
    async saveProvider(config, apiKey) {
      const withKey = { ...config, hasKey: Boolean(apiKey) || config.hasKey };
      const i = providers.findIndex((p) => p.id === withKey.id);
      if (i >= 0) providers[i] = withKey;
      else providers.push(withKey);
      return [...providers];
    },
    async deleteProvider(id) {
      const i = providers.findIndex((p) => p.id === id);
      if (i >= 0) providers.splice(i, 1);
      return [...providers];
    },
    async testProvider() {
      throw new Error("AI接続テストはデスクトップ版でのみ利用できます。");
    },
    async providerModels() {
      throw new Error("モデル一覧の取得はデスクトップ版でのみ利用できます。");
    },
    async chat() {
      throw new Error("AIチャットはデスクトップ版で、AIプロバイダー設定後に利用できます。");
    },
    async propose() {
      throw new Error("AI整理はデスクトップ版で利用できます。");
    },
    async analyze() {
      throw new Error("AI解析はデスクトップ版で利用できます。");
    },
    async nlSearch() {
      throw new Error("自然言語検索はデスクトップ版で利用できます。");
    },
    async executeOrganize() {
      throw new Error("この操作はデスクトップ版でのみ利用できます。");
    },
    fileUrl(path) {
      return svgData(fileName(path), path, path.includes("\\") ? path.slice(0, path.lastIndexOf("\\")) : "");
    },
    startDrag() { /* browser demo: no native drag */ },
    pathForFile() {
      return "";
    },
    async saveDropped() {
      return "";
    },
    onIndexProgress() {
      return () => {};
    },
    onAiProgress() {
      return () => {};
    },
    onDuplicateProgress() {
      return () => {};
    },
  };

  // Seed a couple of AI insights + tags so the layered data model is visible in the demo.
  tagStore.set(`${ROOT_PROJECTS}\\01_YouTube\\edit_v12_final.mp4`, [
    { tag: "YouTube", source: "ai", confidence: 0.93 },
    { tag: "未編集", source: "ai", confidence: 0.61 },
    { tag: "完成", source: "user" },
  ]);
  tagStore.set(`${ROOT_PROJECTS}\\02_Blender\\robot_hero.blend`, [
    { tag: "Blender", source: "ai", confidence: 0.98 },
    { tag: "3DCG", source: "ai", confidence: 0.95 },
  ]);

  void (async () => {
    await new Promise((r) => setTimeout(r, 0));
  })();

  return api;
}

export type { AiAnalysisResult, Proposal };
