// Preload: the only bridge between the sandboxed renderer and the main process.
// Nothing here exposes Node primitives — just a typed, promise-based API surface.
import { contextBridge, ipcRenderer, webUtils } from "electron";

async function call(channel, payload) {
  const res = await ipcRenderer.invoke(channel, payload);
  if (!res || typeof res !== "object") return res;
  if (res.ok === false) {
    const err = new Error(res.error?.message || "操作に失敗しました");
    err.code = res.error?.code;
    throw err;
  }
  return res.data;
}

const listeners = new Map();

function on(channel, cb) {
  const key = String(channel);
  if (!listeners.has(key)) {
    ipcRenderer.on(key, (_e, payload) => {
      for (const fn of listeners.get(key) || []) {
        try {
          fn(payload);
        } catch (err) {
          console.error(err);
        }
      }
    });
    listeners.set(key, new Set());
  }
  listeners.get(key).add(cb);
  return () => listeners.get(key)?.delete(cb);
}

const api = {
  isDesktop: true,
  platform: process.platform,

  bootstrap: () => call("app:bootstrap"),
  saveSettings: (patch) => call("app:settings", patch),
  openDataDir: () => call("app:openDataDir"),
  openLogsDir: () => call("app:openLogsDir"),
  launchRustApp: () => call("app:launchRust"),
  lanStatus: () => call("lan:status"),
  setLan: (payload) => call("lan:set", payload),
  rotateLanToken: () => call("lan:rotateToken"),
  defaults: () => call("app:defaults"),
  systemStats: (opts) => call("sys:stats", opts),
  checkUpdate: () => call("app:checkUpdate"),
  installUpdate: () => call("app:installUpdate"),
  onUpdateStatus: (cb) => on("update:status", cb),

  winMinimize: () => call("win:minimize"),
  winToggleMaximize: () => call("win:toggleMaximize"),
  winClose: () => call("win:close"),
  winState: () => call("win:state"),
  onWinState: (cb) => on("win:state", cb),
  onWindowPos: (cb) => on("window:pos", cb),
  winPos: () => call("win:pos"),

  list: (path, options) => call("fs:list", { path, options }),
  listRoots: (roots, options) => call("fs:listRoots", { roots, options }),
  stat: (paths) => call("fs:stat", { paths }),
  drives: () => call("fs:drives"),
  diskUsage: (path) => call("fs:diskUsage", { path }),
  folderSize: (path, options) => call("fs:folderSize", { path, options }),
  pickFolder: (title, multiple = true) => call("fs:pickFolder", { title, multiple }),
  pickFiles: () => call("fs:pickFiles"),
  pickSaveFile: (title, defaultPath, filters) => call("fs:pickSaveFile", { title, defaultPath, filters }),
  writeFile: (path, data) => call("fs:writeFile", { path, data }),
  compressZip: (paths, dest) => call("fs:compressZip", { paths, dest }),
  extractArchive: (path) => call("fs:extractArchive", { path }),
  openMiniPlayer: (path, kind, playlist) => call("pip:open", { path, kind, playlist }),
  closeMiniPlayer: () => call("pip:close"),
  pipPlaylist: () => call("pip:playlist"),
  mkdir: (parent, name) => call("fs:mkdir", { parent, name }),
  saveDropped: (destDir, name, data) => call("fs:saveDropped", { destDir, name, data }),
  rename: (path, newName) => call("fs:rename", { path, newName }),
  transfer: (paths, destDir, mode) => call("fs:transfer", { paths, destDir, mode }),
  trash: (paths) => call("fs:trash", { paths }),
  deletePaths: (paths) => call("fs:delete", { paths }),
  openPath: (path) => call("fs:open", { path }),
  runElevated: (path) => call("fs:runElevated", { path }),
  openExternal: (url) => call("app:openExternal", { url }),
  notify: (title, body) => call("app:notify", { title, body }),
  integrationsStatus: () => call("integrations:status"),
  saveGoogleCredentials: (payload) => call("integrations:google:save", payload),
  connectGoogle: (payload) => call("integrations:google:connect", payload),
  disconnectGoogle: () => call("integrations:google:disconnect"),
  saveNotion: (payload) => call("integrations:notion:save", payload),
  notionDatabases: (token) => call("integrations:notion:databases", { token }),
  calendarEvents: (payload) => call("integrations:events", payload || {}),
  createShortcut: (paths) => call("fs:createShortcut", { paths }),
  listApps: (force) => call("apps:list", { force }),
  appIcon: (path) => call("apps:icon", { path }),
  scanAppFolder: (path) => call("apps:scanFolder", { path }),
  removeApp: (path) => call("apps:remove", { path }),
  addApps: (paths) => call("apps:add", { paths }),
  saveAppFolders: (folders) => call("apps:saveFolders", { folders }),
  revealPath: (path) => call("fs:reveal", { path }),
  readText: (path, options) => call("fs:readText", { path, max: options?.max }),
  writeText: (path, text) => call("fs:writeText", { path, text }),
  copyText: (text) => call("clipboard:write", { text }),
  clearFsCache: () => call("fs:clearCache"),
  hash: (path) => call("fs:hash", { path }),

  wallpaper: () => call("desk:wallpaper"),
  captureGlass: () => call("glass:capture"),

  mediaTools: () => call("media:tools"),
  clipVideo: (payload) => call("media:clipVideo", payload),
  clipAudio: (payload) => call("media:clipAudio", payload),
  compressVideo: (payload) => call("media:compressVideo", payload),
  onMediaProgress: (cb) => on("media:progress", cb),

  thumb: (path, options) => call("thumb:get", { path, options }),
  folderPreview: (path, options) => call("fs:folderPreview", { path, options }),
  clearThumbs: () => call("thumb:clear"),
  thumbStats: () => call("thumb:stats"),
  setThumbDir: (dir) => call("thumb:setDir", { dir }),
  openThumbDir: () => call("thumb:openDir"),

  scan: (roots) => call("index:scan", { roots }),
  indexStats: () => call("index:stats"),
  search: (query) => call("search:query", { query }),
  findDuplicates: (roots, minSize) => call("duplicates:find", { roots, minSize }),

  saveWorkspace: (ws) => call("ws:save", ws),
  deleteWorkspace: (id) => call("ws:delete", { id }),
  reorderWorkspaces: (ids) => call("ws:reorder", { ids }),
  saveSmartView: (v) => call("sv:save", v),
  deleteSmartView: (id) => call("sv:delete", { id }),
  setTag: (paths, tag, source = "user", confidence) => call("tags:set", { paths, tag, source, confidence }),
  removeTag: (paths, tag, source = "user") => call("tags:remove", { paths, tag, source }),
  tagsFor: (paths) => call("tags:for", { paths }),
  listTags: () => call("tags:list"),
  insight: (path) => call("insight:get", { path }),

  operations: () => call("ops:list"),
  undo: (id) => call("ops:undo", { id }),
  redo: (id) => call("ops:redo", { id }),

  providers: () => call("ai:providers"),
  presets: () => call("ai:presets"),
  saveProvider: (config, apiKey) => call("ai:provider:save", { config, apiKey }),
  deleteProvider: (id) => call("ai:provider:delete", { id }),
  testProvider: (id) => call("ai:provider:test", { id }),
  providerModels: (id) => call("ai:provider:models", { id }),
  chat: (payload) => call("ai:chat", payload),
  propose: (payload) => call("ai:propose", payload),
  analyze: (payload) => call("ai:analyze", payload),
  nlSearch: (payload) => call("ai:nlsearch", payload),
  executeOrganize: (payload) => call("ai:organize:execute", payload),

  fileUrl: (absPath) => `appfile://file/?p=${encodeURIComponent(absPath)}`,
  startDrag: (paths) => ipcRenderer.send("fs:startDrag", { paths }),

  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },

  onOpProgress: (cb) => on("op:progress", cb),
  onIndexProgress: (cb) => on("index:progress", cb),
  onAiProgress: (cb) => on("ai:progress", cb),
  onDuplicateProgress: (cb) => on("duplicates:progress", cb),
};

contextBridge.exposeInMainWorld("api", api);
