import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, Notification, protocol, screen, session, shell } from "electron";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { autoUpdater } = require("electron-updater");
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { execFile, execFileSync, spawn } from "node:child_process";
import os from "node:os";

import { StudioDb, cleanAiTags } from "./services/db.mjs";
import * as fsSvc from "./services/fs-service.mjs";
import { addApps, listApps, removeApp, saveAppFolders, scanAppFolder } from "./services/apps-service.mjs";
import { createAppIconResolver } from "./services/app-icons.mjs";
import { mimeOf } from "./services/kinds.mjs";
import { findFfmpeg, clipVideoToFile, clipAudioToFile, compressVideoToFile, compressVideoNative } from "./services/media-tools.mjs";
import { ThumbnailService } from "./services/thumbnails.mjs";
import { scanRoot } from "./services/indexer.mjs";
import { makeCredentialStore, readSettings, writeSettings, newId, DEFAULT_SETTINGS } from "./services/settings.mjs";
import {
  executePlanned, findDuplicates, normalizePath, planOperations, redoOperation, undoOperation,
} from "./services/operations.mjs";
import { OpenAICompatibleProvider, PROVIDER_PRESETS, capabilitiesFor, normalizeEndpoint } from "./services/ai/providers.mjs";
import { createToolRunner } from "./services/ai/tools.mjs";
import { analyzeFiles, naturalLanguageSearch, proposeOrganization, runChat } from "./services/ai/agent.mjs";
import { imageFacts } from "./services/ai/local-vision.mjs";
import { createLanApiServer } from "./services/lan-api.mjs";
import { makeIntegrations } from "./services/integrations.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;

app.setName("Ekona");
// One-time carry-over from the old app name: keep settings, DB and thumbnails.
try {
  if (process.env.APPDATA) {
    const oldDir = path.join(process.env.APPDATA, "AI File Studio");
    const newDir = path.join(process.env.APPDATA, "Ekona");
    if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) fs.renameSync(oldDir, newDir);
  }
} catch {
  /* if the move fails the app still starts */
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: "appfile",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
  },
]);

const services = {
  db: null,
  thumbs: null,
  credentials: null,
  integrations: null,
  win: null,
};

// LAN API for the iOS app (null while disabled).
let lan = null;
let lanError = "";

let root = process.env.APPDATA ? app.getPath("userData") : process.cwd();

function userPath(...parts) {
  return path.join(root, ...parts);
}

/** Append a line to <userData>/logs/<name>; logging must never break an operation. */
async function appendLog(name, line) {
  try {
    await fsp.mkdir(userPath("logs"), { recursive: true });
    await fsp.appendFile(userPath("logs", name), `${line}\n`, "utf8");
  } catch {
    /* ignore log write failures */
  }
}

// ---------------------------------------------------------------- media protocol
// Streams local files with HTTP Range support so video/audio seeking works.
function registerMediaProtocol() {
  protocol.handle("appfile", async (request) => {
    try {
      const url = new URL(request.url);
      const filePath = url.searchParams.get("p");
      if (!filePath) return new Response("missing path", { status: 400 });
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) return new Response("not a file", { status: 404 });
      const type = mimeOf(filePath);
      const total = stat.size;
      const range = request.headers.get("range");
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m?.[1] ? parseInt(m[1], 10) : 0;
        let end = m?.[2] ? parseInt(m[2], 10) : total - 1;
        if (!m?.[1] && m?.[2]) {
          start = Math.max(0, total - parseInt(m[2], 10));
          end = total - 1;
        }
        end = Math.min(end, total - 1);
        if (start > end) return new Response("bad range", { status: 416 });
        const stream = fs.createReadStream(filePath, { start, end });
        return new Response(Readable.toWeb(stream), {
          status: 206,
          headers: {
            "Content-Type": type,
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": String(end - start + 1),
            "Cache-Control": "no-store",
          },
        });
      }
      return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
        status: 200,
        headers: {
          "Content-Type": type,
          "Content-Length": String(total),
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });
}

// ---------------------------------------------------------------- helpers
function send(channel, payload) {
  if (services.win && !services.win.isDestroyed()) services.win.webContents.send(channel, payload);
}

function collectAllowedRoots(extra = []) {
  const settings = readSettings(services.db);
  const workspaceRoots = services.db.getWorkspaces().flatMap((w) => w.roots || []);
  const all = [...(settings.allowedRoots || []), ...workspaceRoots, ...extra].filter(Boolean);
  return [...new Set(all.map((r) => path.resolve(r)))];
}

function providerConfigs() {
  const stored = services.db.getProviders();
  return stored.map((c) => ({
    ...c,
    endpoint: c.endpoint || "",
    hasKey: services.credentials.has(c.id),
    local: Boolean(c.local),
    capabilities: capabilitiesFor(c.model, c.capabilities),
  }));
}

async function resolveProvider(providerId) {
  const stored = services.db.getProviders();
  const config =
    stored.find((c) => c.id === providerId) ||
    stored.find((c) => c.enabled !== false) ||
    stored[0];
  if (!config) {
    throw new Error("AIプロバイダーが未設定です。右上の設定 → AI から追加してください。");
  }
  if (!config.endpoint) throw new Error(`「${config.name || config.id}」のAPIエンドポイントが未設定です。`);
  if (!config.model) throw new Error(`「${config.name || config.id}」のモデル名が未設定です。`);
  const key = services.credentials.get(config.id);
  if (config.requiresKey && !key) throw new Error("APIキーが設定されていません（設定 → AI）。");
  return new OpenAICompatibleProvider(config, key);
}

// ---------------------------------------------------------------- LAN API (iOS)
function lanUrls(port) {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item && !item.internal && String(item.family) === "IPv4") {
        urls.push(`http://${item.address}:${port}`);
      }
    }
  }
  return [...new Set(urls)];
}

function lanStatus() {
  const settings = readSettings(services.db);
  const port = lan?.port || Number(settings.lanPort) || 47831;
  return {
    enabled: Boolean(settings.lanEnabled),
    running: Boolean(lan),
    port,
    token: settings.lanToken || "",
    urls: lanUrls(port),
    error: lanError,
  };
}

async function syncLanApi() {
  await lan?.stop();
  lan = null;
  lanError = "";
  const settings = readSettings(services.db);
  if (!settings.lanEnabled || !settings.lanToken) return;
  try {
    lan = createLanApiServer({
      token: settings.lanToken,
      version: app.getVersion(),
      port: Number(settings.lanPort) || 47831,
      allowedRoots: () => collectAllowedRoots(),
      workspaces: () =>
        services.db.getWorkspaces().map((w) => ({ id: w.id, name: w.name, icon: w.icon, roots: w.roots || [] })),
      listFolder: (target, options) => fsSvc.listFolder(target, options),
      thumbs: services.thumbs,
      search: async (query) => {
        const provider = await resolveProvider();
        const parsed = await naturalLanguageSearch({ provider, query });
        const results = services.db.search({ ...parsed.query, roots: collectAllowedRoots(), limit: 500 });
        return { interpretation: parsed.interpretation, count: results.length, results };
      },
      propose: async (target, instruction) => {
        const provider = await resolveProvider();
        const entries = (
          await fsSvc.listFolder(target, { offset: 0, limit: 4000, sort: "name", order: "asc" })
        ).entries;
        return proposeOrganization({ provider, root: target, entries, instruction });
      },
      execute: async ({ root: target, operations }) => {
        const allowedRoots = collectAllowedRoots([target].filter(Boolean));
        const planned = await planOperations(operations, { allowedRoots });
        const outcome = await executePlanned(planned, {
          shell,
          db: services.db,
          title: "iOS AI整理",
        });
        fsSvc.clearCaches();
        void appendLog(
          "operations.log",
          JSON.stringify({
            title: "iOS AI整理",
            root: target || null,
            planned: planned.length,
            ok: outcome.okCount,
            failed: outcome.failCount,
            at: new Date().toISOString(),
          }),
        );
        return {
          okCount: outcome.okCount,
          failCount: outcome.failCount,
          results: outcome.results,
          entryId: outcome.entry.id,
        };
      },
      onLog: (line) => void appendLog("lan-api.log", line),
    });
    await lan.start();
  } catch (err) {
    lan = null;
    lanError = err.message;
    void appendLog("lan-api.log", `start failed: ${err.message}`);
  }
}

function toolRunner(extraRoots = [], { allowWrite = false } = {}) {
  return createToolRunner({
    db: services.db,
    listFolder: fsSvc.listFolder,
    statPaths: fsSvc.statPaths,
    allowedRoots: collectAllowedRoots(extraRoots),
    allowWrite,
  });
}

/** Wrap every handler so a thrown error reaches the renderer as a friendly message. */
// Windows .lnk creation for files and folders: "<name> - ショートカット.lnk" beside
// the target (the same place Explorer puts it). WScript.Shell is driven through
// PowerShell so non-ASCII paths and names survive intact.
const SHORTCUT_PS = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$jobs = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:AIFS_SHORTCUT_JOBS)) | ConvertFrom-Json
$shell = New-Object -ComObject WScript.Shell
$out = @()
foreach ($j in $jobs) {
  try {
    $sc = $shell.CreateShortcut([string]$j.lnk)
    $sc.TargetPath = [string]$j.target
    if ($j.isDir) { $sc.WorkingDirectory = [string]$j.target } else { $sc.WorkingDirectory = Split-Path -Parent ([string]$j.target) }
    $sc.Save()
    $out += @{ ok = $true; error = $null }
  } catch {
    $out += @{ ok = $false; error = $_.Exception.Message }
  }
}
if ($out.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($out) -Compress }
`;

function createShortcuts(paths) {
  const jobs = [];
  const taken = new Set();
  for (const raw of Array.isArray(paths) ? paths : []) {
    const target = String(raw || "");
    if (!target) continue;
    let st;
    try {
      st = fs.statSync(target);
    } catch {
      jobs.push({ target, error: "ファイルが見つかりません" });
      continue;
    }
    const isDir = st.isDirectory();
    const dir = path.dirname(target);
    const stem = isDir ? path.basename(target) : path.basename(target, path.extname(target));
    const base = `${stem} - ショートカット`;
    let lnk = path.join(dir, `${base}.lnk`);
    let i = 2;
    while (taken.has(lnk.toLowerCase()) || fs.existsSync(lnk)) {
      lnk = path.join(dir, `${base} (${i}).lnk`);
      i++;
    }
    taken.add(lnk.toLowerCase());
    jobs.push({ target, lnk, isDir });
  }
  const valid = jobs.filter((j) => j.lnk);
  if (!valid.length) {
    return Promise.resolve(jobs.map((j) => ({ ok: false, path: "", target: j.target, error: j.error || "ショートカットを作成できませんでした" })));
  }
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SHORTCUT_PS],
      {
        windowsHide: true,
        env: { ...process.env, AIFS_SHORTCUT_JOBS: Buffer.from(JSON.stringify(valid), "utf8").toString("base64") },
      },
      (err, stdout) => {
        let ps = [];
        try {
          const parsed = JSON.parse(String(stdout || "").trim());
          ps = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        } catch {
          /* output missing or not JSON: treated as failure below */
        }
        const fallback = err ? String(err.message || err) : "ショートカットを作成できませんでした";
        const out = jobs.map((j) => {
          if (!j.lnk) return { ok: false, path: "", target: j.target, error: j.error };
          const r = ps[valid.indexOf(j)];
          return r?.ok
            ? { ok: true, path: j.lnk, target: j.target }
            : { ok: false, path: j.lnk, target: j.target, error: r?.error || fallback };
        });
        resolve(out);
      },
    );
  });
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: { code: err.code || "ERR", message: err?.message || String(err) } };
    }
  });
}

// ---------------------------------------------------------------- hardware stats
// Windows exposes an NPU through the MCDM "GPU Engine" performance counters, as a
// Compute engine under the NPU's own LUID. A PowerShell helper samples that counter
// once a second and prints the percentage; RAM comes straight from the OS.
let npuMonitor = { proc: null, latest: null, starting: false, lastRequest: 0 };

const NPU_MONITOR_SCRIPT = `
param([string]$LuidFile = "")
$ErrorActionPreference = "SilentlyContinue"
$savedLuid = $null
if ($LuidFile -and (Test-Path $LuidFile)) {
  $saved = (Get-Content $LuidFile -Raw).Trim()
  if ($saved) { $savedLuid = $saved }
}
$procNames = @{}
$npuLuid = $null
$ticks = 0
while ($true) {
  $ticks++
  if (($ticks % 120) -eq 0) { $procNames = @{} }
  $rows = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine
  $byLuid = @{}
  foreach ($row in $rows) {
    if ($row.Name -notmatch "luid_0x([0-9A-Fa-f]{8})_0x([0-9A-Fa-f]{8})") { continue }
    $luid = "0x" + $matches[1] + $matches[2]
    $eng = ""
    if ($row.Name -match "engtype_(.+)$") { $eng = $matches[1] }
    $proc = ""
    if ($row.Name -match "^pid_(\\d+)_") {
      $procId = [int]$matches[1]
      if (-not $procNames.ContainsKey($procId)) {
        $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
        $procNames[$procId] = if ($p) { $p.ProcessName } else { "" }
      }
      $proc = $procNames[$procId]
    }
    if (-not $byLuid.ContainsKey($luid)) { $byLuid[$luid] = New-Object System.Collections.ArrayList }
    [void]$byLuid[$luid].Add(@{ Eng = $eng; Util = [double]$row.UtilizationPercentage; Proc = $proc })
  }
  # The NPU runtime (ryzenai-server / lemonade) also registers on the iGPU LUID, so a
  # plain "which LUID mentions this process" pick can land on the graphics adapter and
  # report GPU load. The NPU LUID is the one that carries compute engines only.
  $detected = $null
  $bestScore = -100000
  foreach ($key in $byLuid.Keys) {
    $items = $byLuid[$key]
    $hasNpu = $false
    $hasCompute = $false
    $graphics = $false
    $procs = @{}
    foreach ($it in $items) {
      if ($it.Eng -match "^(3D|Copy|Video|Security|Timer|VR|LegacyOverlay|OFA)") { $graphics = $true }
      if ($it.Eng -eq "Compute") { $hasCompute = $true }
      if ($it.Proc) {
        $procs[$it.Proc] = $true
        if ($it.Proc -match "(?i)^(ryzenai|lemonade|xdna|npu)") { $hasNpu = $true }
      }
    }
    # A compute-only adapter is the NPU; a matching process name only makes it the better pick.
    if (-not $hasCompute -or $graphics) { continue }
    $score = 0
    if ($hasNpu) { $score += 100 }
    $score -= $procs.Count
    if ($score -gt $bestScore) { $bestScore = $score; $detected = $key }
  }
  if ($detected) {
    $npuLuid = $detected
    if ($LuidFile -and $detected -ne $savedLuid) {
      Set-Content -Path $LuidFile -Value $detected -Encoding ASCII
      $savedLuid = $detected
    }
  } elseif ($savedLuid -and $byLuid.ContainsKey($savedLuid)) {
    $npuLuid = $savedLuid
  } else {
    $npuLuid = $null
  }
  $value = "na"
  if ($npuLuid -and $byLuid.ContainsKey($npuLuid)) {
    $sum = 0.0
    foreach ($it in $byLuid[$npuLuid]) { $sum += $it.Util }
    if ($sum -gt 100) { $sum = 100 }
    $value = [math]::Round($sum, 1)
  }
  [Console]::Out.WriteLine($value)
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 2000
}
`;

function startNpuMonitor() {
  if (npuMonitor.proc || npuMonitor.starting || process.platform !== "win32") return;
  npuMonitor.starting = true;
  // Runtime helpers live under logs/ so they are not mixed into the data folder.
  const scriptPath = userPath("logs", "npu-monitor.ps1");
  try {
    fs.mkdirSync(userPath("logs"), { recursive: true });
    fs.writeFileSync(scriptPath, NPU_MONITOR_SCRIPT, "utf8");
  } catch {
    npuMonitor.starting = false;
    return;
  }
  const proc = spawn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-LuidFile", userPath("logs", "npu-luid.txt")],
    { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  let buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const num = Number(line);
      npuMonitor.latest = Number.isFinite(num) ? Math.max(0, Math.min(100, num)) : null;
    }
  });
  proc.on("exit", () => {
    npuMonitor.proc = null;
    npuMonitor.starting = false;
    npuMonitor.latest = null;
  });
  npuMonitor.proc = proc;
}

// ---------------------------------------------------------------- IPC
function registerIpc() {
  // --- bootstrap -------------------------------------------------------------
  handle("app:bootstrap", async () => {
    let settings = readSettings(services.db);
    // Pin the Trash and Downloads folders once, so they are always one click away.
    if (!settings.pinnedDefaultsAdded) {
      const existing = Array.isArray(settings.pinnedPaths) ? settings.pinnedPaths : [];
      const defaults = ["::trash", app.getPath("downloads")].filter(Boolean);
      const additions = defaults.filter((p) => !existing.includes(p));
      settings = writeSettings(services.db, {
        pinnedPaths: [...existing, ...additions],
        pinnedDefaultsAdded: true,
      });
    }
    return {
      platform: process.platform,
      version: app.getVersion(),
      iconPath: appIconPath() || null,
      home: fsSvc.homeDir(),
      drives: await fsSvc.getDrives(),
      dataDir: root,
      workspaces: services.db.getWorkspaces(),
      smartViews: services.db.getSmartViews(),
      providers: providerConfigs(),
      presets: PROVIDER_PRESETS,
      settings,
      tags: services.db.allTags(),
      operations: services.db.listOperations(60),
      scanStates: services.db.scanStates(),
      thumbStats: await services.thumbs.stats(),
      credentialStorage: services.credentials.isAvailable() ? "dpapi" : "unavailable",
    };
  });

  handle("app:settings", async (patch) => {
    const next = writeSettings(services.db, patch);
    // Switching to glass is an explicit user action: always re-apply the acrylic,
    // even if the cached theme already says glass (Windows may have dropped it).
    if (patch && patch.theme) applyWindowTheme(services.win, patch.theme, { force: patch.theme === "glass" });
    return next;
  });

  // --- filesystem ------------------------------------------------------------
  handle("fs:list", async (args) => fsSvc.listFolder(args.path, args.options || {}));
  handle("fs:listRoots", async (args) => fsSvc.listRoots(args.roots || [], args.options || {}));
  handle("fs:stat", async (args) => fsSvc.statPaths(args.paths || []));
  handle("fs:drives", async () => fsSvc.getDrives());
  handle("fs:diskUsage", async (args) => fsSvc.diskUsage(args?.path || ""));
  handle("fs:folderSize", async (args) => fsSvc.folderSize(args?.path || "", args?.options || {}));
  handle("fs:pickFolder", async (args) => {
    const res = await dialog.showOpenDialog(services.win, {
      title: args?.title || "フォルダを選択",
      properties: ["openDirectory", ...(args?.multiple === false ? [] : ["multiSelections"]), "dontAddToRecent"],
    });
    return res.canceled ? [] : res.filePaths;
  });
  handle("fs:pickFiles", async () => {
    const res = await dialog.showOpenDialog(services.win, {
      title: "ファイルを選択",
      properties: ["openFile", "multiSelections"],
    });
    return res.canceled ? [] : res.filePaths;
  });
  handle("fs:pickSaveFile", async (args) => {
    const res = await dialog.showSaveDialog(services.win, {
      title: args?.title || "保存先",
      defaultPath: args?.defaultPath,
      filters: args?.filters || [{ name: "All", extensions: ["*"] }],
    });
    return res.canceled ? null : (res.filePath || null);
  });
  handle("fs:writeFile", async (args) => {
    const fp = args?.path;
    const data = args?.data;
    if (!fp || !data) throw new Error("invalid file data");
    await fsp.mkdir(path.dirname(fp), { recursive: true });
    await fsp.writeFile(fp, Buffer.from(data, "base64"));
    return fp;
  });
  handle("fs:writeText", async (args) => {
    const fp = args?.path;
    const text = args?.text;
    if (!fp || typeof text !== "string") throw new Error("invalid text data");
    const info = await fsp.stat(fp);
    if (info.size > 64 * 1024 * 1024) throw new Error("ファイルが大きすぎて保存できません（64MB上限）");
    await fsp.writeFile(fp, text, "utf8");
    const next = await fsp.stat(fp);
    return { size: next.size, mtime: next.mtimeMs };
  });
  // --- media tools (FFmpeg) --------------------------------------------------
  handle("media:tools", async () => ({ ffmpeg: Boolean(findFfmpeg()) }));
  handle("media:clipVideo", async (args) => {
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) throw new Error("FFmpeg が見つかりません");
    const input = String(args?.path || "");
    const dest = String(args?.dest || "");
    if (!input || !dest) throw new Error("invalid clip request");
    if (!fs.existsSync(input)) throw new Error("元の動画が見つかりません");
    return clipVideoToFile({
      ffmpeg,
      input,
      dest,
      start: Number(args?.start) || 0,
      end: Number(args?.end) || 0,
      onProgress: (p) => send("media:progress", { percent: Math.round(p), msg: `クリップを保存中… ${Math.round(p)}%` }),
    });
  });
  handle("media:clipAudio", async (args) => {
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) throw new Error("FFmpeg が見つかりません");
    const input = String(args?.path || "");
    const dest = String(args?.dest || "");
    if (!input || !dest) throw new Error("invalid clip request");
    if (!fs.existsSync(input)) throw new Error("元の音声が見つかりません");
    return clipAudioToFile({
      ffmpeg,
      input,
      dest,
      start: Number(args?.start) || 0,
      end: Number(args?.end) || 0,
      onProgress: (p) => send("media:progress", { percent: Math.round(p), msg: `クリップを保存中… ${Math.round(p)}%` }),
    });
  });
  handle("media:compressVideo", async (args) => {
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) throw new Error("FFmpeg が見つかりません");
    const input = String(args?.path || "");
    const dest = String(args?.dest || "");
    if (!input || !dest) throw new Error("invalid compress request");
    if (!fs.existsSync(input)) throw new Error("元の動画が見つかりません");
    const targetMB = Number(args?.targetMB) || 10;
    const onProgress = (p) => send("media:progress", { percent: Math.round(p), msg: `圧縮中… ${Math.round(p)}%` });
    // Rust helper first: single-pass encode (about a quarter faster than two-pass).
    const native = await compressVideoNative({
      nativeExe: fsSvc.nativeCorePath(),
      ffmpeg,
      input,
      dest,
      targetMB,
      onProgress,
    });
    if (native) return dest;
    return compressVideoToFile({ ffmpeg, input, dest, targetMB, onProgress });
  });
  handle("fs:compressZip", async (args) => {
    const paths = Array.isArray(args?.paths) ? args.paths : [];
    if (!paths.length) throw new Error("no paths");
    let dest = args?.dest;
    if (!dest) {
      const res = await dialog.showSaveDialog(services.win, {
        title: "ZIP に圧縮",
        defaultPath: path.join(path.dirname(paths[0]), "archive.zip"),
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (res.canceled || !res.filePath) return null;
      dest = res.filePath;
    }
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const exec = promisify(execFile);
    const ps = "Compress-Archive -LiteralPath @(" + paths.map((pp) => "'" + String(pp).replace(/'/g, "''") + "'").join(",") + ") -DestinationPath '" + String(dest).replace(/'/g, "''") + "' -Force";
    await exec("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true });
    return dest;
  });
  // Extract an archive (zip, 7z, rar, tar, gz...) into a folder beside it.
  // 7-Zip is used when installed; Windows' own tar.exe (libarchive) covers zip and
  // 7z on machines without it, and PowerShell Expand-Archive is the last resort for zip.
  handle("fs:extractArchive", async (args) => {
    const archive = String(args?.path || "");
    if (!archive) throw new Error("展開するファイルがありません");
    if (!fs.existsSync(archive)) throw new Error("ファイルが見つかりません");
    const ext = path.extname(archive).slice(1).toLowerCase();
    const base = path.basename(archive, path.extname(archive)).trim() || "extracted";
    const parent = path.dirname(archive);
    // Never write into an existing folder: "name", "name (2)", ...
    let dest = path.join(parent, base);
    let n = 2;
    while (fs.existsSync(dest)) {
      dest = path.join(parent, `${base} (${n})`);
      n++;
    }
    await fsp.mkdir(dest, { recursive: true });
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const exec = promisify(execFile);
    const errors = [];
    const sevenZip = [
      path.join(process.env.ProgramFiles || "C:\\Program Files", "7-Zip", "7z.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "7-Zip", "7z.exe"),
    ].find((p) => fs.existsSync(p));
    if (sevenZip) {
      try {
        await exec(sevenZip, ["x", "-y", `-o${dest}`, archive], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        return { path: dest, tool: "7-Zip" };
      } catch (err) {
        errors.push(String(err?.stderr || err?.message || err).trim());
      }
    }
    const tarExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (fs.existsSync(tarExe)) {
      try {
        await exec(tarExe, ["-xf", archive, "-C", dest], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        return { path: dest, tool: "tar" };
      } catch (err) {
        errors.push(String(err?.stderr || err?.message || err).trim());
      }
    }
    if (ext === "zip") {
      try {
        const ps = `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
        await exec("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        return { path: dest, tool: "Expand-Archive" };
      } catch (err) {
        errors.push(String(err?.stderr || err?.message || err).trim());
      }
    }
    // Nothing worked: remove the empty folder we made so no clutter stays behind.
    await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
    const hint = sevenZip ? "" : "（.7z や .rar を展開するには 7-Zip をインストールしてください）";
    throw new Error(`展開できませんでした${hint}${errors.length ? `: ${errors[0].split(/\r?\n/).pop()}` : ""}`);
  });
  // Mini player window (picture-in-picture): a small always-on-top window that
  // shows only the video or audio player for one file.
  handle("pip:open", async (args) => {
    const target = String(args?.path || "");
    const kind = args?.kind === "audio" ? "audio" : "video";
    if (!target || !fs.existsSync(target)) throw new Error("ファイルが見つかりません");
    const rawList = Array.isArray(args?.playlist) ? args.playlist : [];
    const playlist = [target];
    for (const p of rawList) {
      const item = typeof p === "string" ? p : "";
      if (!item || playlist.includes(item) || !fs.existsSync(item)) continue;
      playlist.push(item);
      if (playlist.length >= 1000) break;
    }
    miniPlayerPlaylist = playlist;
    if (miniPlayerWin && !miniPlayerWin.isDestroyed()) {
      miniPlayerWin.close();
      miniPlayerWin = null;
    }
    const prev = miniPlayerBounds[kind];
    const win = new BrowserWindow({
      width: prev?.width ?? (kind === "video" ? 480 : 400),
      height: prev?.height ?? (kind === "video" ? 320 : 168),
      ...(prev && prev.x !== undefined && prev.y !== undefined ? { x: prev.x, y: prev.y } : {}),
      minWidth: 300,
      minHeight: kind === "video" ? 200 : 120,
      title: path.basename(target),
      icon: appIconPath(),
      frame: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#0d0f13",
      webPreferences: {
        preload: path.join(__dirname, "preload.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    miniPlayerWin = win;
    try {
      win.setAlwaysOnTop(true, "floating");
    } catch {
      /* older Windows */
    }
    win.once("ready-to-show", () => win.show());
    win.on("close", () => {
      try {
        if (!win.isDestroyed() && !win.isMinimized()) miniPlayerBounds[kind] = win.getBounds();
      } catch {
        /* keep the previous bounds */
      }
    });
    win.on("closed", () => {
      if (miniPlayerWin === win) miniPlayerWin = null;
    });
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) {
      await win.loadURL(`${devUrl}${devUrl.includes("?") ? "&" : "?"}mini=${kind}&p=${encodeURIComponent(target)}`);
    } else {
      await win.loadFile(path.join(__dirname, "..", "dist", "index.html"), { query: { mini: kind, p: target } });
    }
    return true;
  });
  handle("pip:close", async () => {
    if (miniPlayerWin && !miniPlayerWin.isDestroyed()) miniPlayerWin.close();
    miniPlayerWin = null;
    return true;
  });
  handle("pip:playlist", async () => miniPlayerPlaylist);
  handle("fs:mkdir", async (args) => fsSvc.createFolder(args.parent, args.name));
  handle("fs:saveDropped", async (args) => {
    const destDir = args?.destDir;
    const name = args?.name || "dropped";
    const data = args?.data; // base64
    if (!destDir || !data) throw new Error("invalid dropped file");
    await fsp.mkdir(destDir, { recursive: true });
    // Avoid overwriting: append (1), (2), ...
    let target = path.join(destDir, name);
    let i = 1;
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    while (fs.existsSync(target)) {
      target = path.join(destDir, `${base} (${i})${ext}`);
      i++;
    }
    await fsp.writeFile(target, Buffer.from(data, "base64"));
    return target;
  });
  handle("fs:rename", async (args) => {
    const dest = await fsSvc.renamePath(args.path, args.newName);
    if (dest !== args.path) {
      services.db.addOperation({
        id: newId("op"),
        at: Date.now(),
        kind: "user",
        title: "名前変更",
        detail: JSON.stringify({ renamed: 1, results: [{ ok: true, type: "rename", from: args.path, to: dest }] }),
        undo: { steps: [{ type: "rename", from: dest, to: args.path }], createdFolders: [] },
      });
    }
    return dest;
  });
  handle("fs:transfer", async (args) => {
    const results = await fsSvc.transferPaths(args.paths, args.destDir, args.mode, (p) =>
      send("op:progress", { ...p, label: args.mode === "move" ? "移動" : "コピー" }),
    );
    send("op:progress", { kind: args.mode, label: args.mode === "move" ? "移動" : "コピー", done: results.length, total: results.length, finished: true });
    const done = results.filter((r) => r.ok && r.dest && r.dest !== r.src);
    // Manual moves/copies are undoable too — not just AI-approved operations.
    const steps = done.map((r) =>
      args.mode === "move"
        ? { type: "move", from: r.dest, to: r.src }
        : { type: "remove_copy", target: r.dest },
    );
    services.db.addOperation({
      id: newId("op"),
      at: Date.now(),
      kind: "user",
      title: args.mode === "move" ? "移動" : "コピー",
      detail: JSON.stringify({
        moved: args.mode === "move" ? done.length : 0,
        copied: args.mode === "copy" ? done.length : 0,
        count: done.length,
        failed: results.length - done.length,
        dest: args.destDir,
        results,
      }),
      undo: steps.length ? { steps, createdFolders: [] } : null,
    });
    return results;
  });
  handle("fs:trash", async (args) => {
    const results = await fsSvc.trashPaths(args.paths, shell, (p) => send("op:progress", { ...p, label: "ゴミ箱へ移動" }));
    send("op:progress", { kind: "trash", label: "ゴミ箱へ移動", done: results.length, total: results.length, finished: true });
    services.db.addOperation({
      id: newId("op"),
      at: Date.now(),
      kind: "user",
      title: "ゴミ箱へ移動",
      detail: JSON.stringify({ count: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }),
      undo: null,
    });
    return results;
  });
  // Explicit fallback for locations without a Recycle Bin (network drives/NAS).
  handle("fs:delete", async (args) => {
    const results = await fsSvc.deletePaths(args.paths || [], (p) => send("op:progress", { ...p, label: "完全に削除" }));
    send("op:progress", { kind: "delete", label: "完全に削除", done: results.length, total: results.length, finished: true });
    services.db.addOperation({
      id: newId("op"),
      at: Date.now(),
      kind: "user",
      title: "完全削除",
      detail: JSON.stringify({ count: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }),
      undo: null,
    });
    return results;
  });
  handle("fs:open", async (args) => {
    const err = await shell.openPath(args.path);
    if (err) throw new Error(err);
    return true;
  });
  // Start a program with the Windows administrator (UAC) prompt. The user still has to
  // approve the prompt. A cancel comes back as an error so the UI can show a toast.
  handle("fs:runElevated", async (args) => {
    const target = String(args?.path || "");
    if (!target) throw new Error("実行するファイルがありません");
    if (process.platform !== "win32") throw new Error("管理者として実行は Windows でのみ利用できます");
    const ext = path.extname(target).toLowerCase();
    if (![".exe", ".lnk", ".msc", ".bat", ".cmd"].includes(ext)) {
      throw new Error("管理者として実行できるのは exe / lnk / msc / bat / cmd ファイルだけです");
    }
    const st = await fsp.stat(target).catch(() => null);
    if (!st || st.isDirectory()) throw new Error("ファイルが見つかりません");
    const quote = (v) => `'${String(v).replace(/'/g, "''")}'`;
    const ps = `Start-Process -FilePath ${quote(target)} -Verb RunAs`;
    const { promisify } = await import("node:util");
    try {
      await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
        windowsHide: true,
        timeout: 60_000,
      });
      return true;
    } catch (err) {
      const text = `${err?.stderr || ""} ${err?.message || ""}`;
      if (/cancel|取消|キャンセル/i.test(text)) throw new Error("管理者としての実行が取り消されました");
      throw new Error("管理者として実行できませんでした");
    }
  });
  handle("fs:reveal", async (args) => {
    shell.showItemInFolder(args.path);
    return true;
  });
  handle("fs:createShortcut", async (args) => createShortcuts(args?.paths));
  // Native Windows drag: give other apps (Explorer, editors...) the real file paths.
  ipcMain.on("fs:startDrag", (event, args) => {
    try {
      const paths = (Array.isArray(args?.paths) ? args.paths : []).filter((p) => typeof p === "string" && p);
      if (!paths.length) return;
      let icon = nativeImage.createFromPath(appIconPath() || "");
      if (!icon || icon.isEmpty()) {
        icon = nativeImage.createFromDataURL(
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        );
      }
      event.sender.startDrag({ file: paths[0], files: paths, icon });
    } catch {
      /* drag start is best-effort */
    }
  });
  handle("fs:readText", async (args) => fsSvc.readTextFile(args.path, { max: args?.max }));
  // A manual reload must bypass the short-lived name/stat caches, otherwise an edited
  // file keeps its old timestamp (and its old thumbnail) for up to a minute.
  const appIconCache = new Map();
  const resolveAppIcon = createAppIconResolver({ app, shell, nativeImage });
  handle("apps:list", async (args) =>
    listApps({ force: Boolean(args?.force), cacheDir: app.getPath("userData") }),
  );
  handle("apps:icon", async (args) => {
    const target = String(args?.path || "");
    if (!target) return null;
    if (appIconCache.has(target)) return appIconCache.get(target);
    try {
      const img = await resolveAppIcon(target);
      const url = img ? img.resize({ width: 48, height: 48 }).toDataURL() : null;
      if (appIconCache.size > 800) appIconCache.clear();
      appIconCache.set(target, url);
      return url;
    } catch {
      return null;
    }
  });
  handle("apps:scanFolder", async (args) =>
    scanAppFolder({ folderPath: args?.path, cacheDir: app.getPath("userData") }),
  );
  handle("apps:remove", async (args) => removeApp({ filePath: args?.path, cacheDir: app.getPath("userData") }));
  handle("apps:add", async (args) => {
    const res = await addApps({ paths: args?.paths, cacheDir: app.getPath("userData") });
    for (const a of res.apps) appIconCache.delete(a.path);
    return res;
  });
  handle("apps:saveFolders", async (args) =>
    saveAppFolders({ folders: args?.folders, cacheDir: app.getPath("userData") }),
  );
  handle("fs:clearCache", async () => {
    fsSvc.clearCaches();
    return true;
  });
  handle("clipboard:write", async (args) => {
    clipboard.writeText(String(args?.text ?? ""));
    return true;
  });
  handle("fs:hash", async (args) => fsSvc.hashFile(args.path));

  // The liquid glass backdrop. Windows acrylic cannot blur behind the client area
  // unless the window is transparent, and a transparent window loses resize/snap,
  // so the renderer paints the desktop wallpaper itself and blurs it with CSS.
  // Cache the wallpaper keyed by its file path and mtime, so a changed desktop
  // wallpaper is picked up without re-reading the image on every call.
  let wallpaperCache = { file: null, mtime: 0, data: null, loaded: false };
  handle("desk:wallpaper", async () => {
    try {
      const out = await new Promise((resolve, reject) => {
        execFile(
          "reg",
          ["query", "HKCU\\Control Panel\\Desktop", "/v", "WallPaper"],
          { windowsHide: true },
          (err, stdout) => (err ? reject(err) : resolve(stdout)),
        );
      });
      const m = /WallPaper\s+REG_SZ\s+(.+)/.exec(String(out));
      const file = m?.[1]?.trim();
      if (!file || !fs.existsSync(file)) {
        wallpaperCache = { file: null, mtime: 0, data: null, loaded: true };
        return null;
      }
      const stat = fs.statSync(file);
      if (
        wallpaperCache.loaded &&
        wallpaperCache.file === file &&
        wallpaperCache.mtime === stat.mtimeMs &&
        wallpaperCache.data
      ) {
        return wallpaperCache.data;
      }
      const img = nativeImage.createFromPath(file);
      if (img && !img.isEmpty()) {
        const { width } = img.getSize();
        // The backdrop is blurred, so 1920 wide is plenty and keeps the copy small.
        const sized = width > 1920 ? img.resize({ width: 1920, quality: "good" }) : img;
        const data = `data:image/jpeg;base64,${sized.toJPEG(82).toString("base64")}`;
        wallpaperCache = { file, mtime: stat.mtimeMs, data, loaded: true };
        return data;
      }
      wallpaperCache = { file, mtime: stat.mtimeMs, data: null, loaded: true };
      return null;
    } catch {
      /* no wallpaper readable: the renderer keeps its gradient fallback */
    }
    if (!wallpaperCache.loaded) wallpaperCache.loaded = true;
    return wallpaperCache.data;
  });

  // The unfocused liquid-glass backdrop: capture the desktop behind a glass window.
  // The window is hidden from the capture for a moment (setContentProtection), so
  // the image holds what is really behind it: the live desktop wallpaper (including
  // animated wallpapers) and the other windows. Returns null when capture fails.
  handle("glass:capture", async () => {
    const win = services.win;
    if (!win || win.isDestroyed()) return null;
    try {
      const g = glassGeometry(win, false);
      if (!g) return null;
      const tw = Math.min(1600, Math.max(640, g.dw));
      const th = Math.max(1, Math.round((tw * g.dh) / g.dw));
      try {
        win.setContentProtection(true);
      } catch {
        /* not supported: capture may include this window */
      }
      let sources = [];
      try {
        sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: tw, height: th },
          fetchWindowIcons: false,
        });
      } finally {
        try {
          win.setContentProtection(false);
        } catch {
          /* ignore */
        }
      }
      if (!sources.length) return null;
      const d = screen.getDisplayMatching(win.getContentBounds());
      const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
      if (!src || !src.thumbnail || src.thumbnail.isEmpty()) return null;
      return {
        data: `data:image/jpeg;base64,${src.thumbnail.toJPEG(76).toString("base64")}`,
        wx: g.wx,
        wy: g.wy,
        dx: g.dx,
        dy: g.dy,
        dw: g.dw,
        dh: g.dh,
        scale: g.scale,
      };
    } catch {
      try {
        win.setContentProtection(false);
      } catch {
        /* ignore */
      }
      return null;
    }
  });

  // --- thumbnails ------------------------------------------------------------
  handle("thumb:get", async (args) => services.thumbs.get(args.path, args.options || {}));
  // A folder tile shows a few thumbnails of its contents without opening it.
  handle("fs:folderPreview", async (args) => {
    const dir = args?.path;
    if (!dir) return [];
    const limit = Math.min(6, Math.max(1, Number(args?.options?.limit) || 4));
    const force = !!args?.options?.force;
    const px = Math.min(512, Math.max(32, Math.round(Number(args?.options?.px) || 200)));
    let entries = [];
    try {
      const res = await fsSvc.listFolder(dir, { offset: 0, limit: 80, sort: "name", order: "asc" });
      entries = res.entries;
    } catch {
      return [];
    }
    const picks = entries
      .filter((e) => !e.isDir && (e.kind === "image" || e.kind === "video" || e.ext === "pdf"))
      .slice(0, limit);
    const out = [];
    for (const e of picks) {
      try {
        out.push(await services.thumbs.get(e.path, { mtime: e.mtime, size: e.size, px, force }));
      } catch {
        /* unreadable or unsupported media: just skip it */
      }
    }
    return out;
  });
  handle("thumb:clear", async () => {
    await services.thumbs.clear();
    return services.thumbs.stats();
  });
  handle("thumb:stats", async () => services.thumbs.stats());
  handle("thumb:openDir", async () => {
    await services.thumbs.ensureDir();
    shell.openPath(services.thumbs.cacheDir);
    return true;
  });
  // Moving the cache keeps the existing thumbnails: every file is moved first, then
  // the new location is persisted, so a failure leaves the old cache usable.
  handle("thumb:setDir", async (args) => {
    const dir = String(args?.dir || "").trim();
    if (!dir || !path.isAbsolute(dir)) throw new Error("保存先のパスが不正です");
    const moved = await services.thumbs.relocate(dir);
    writeSettings(services.db, { thumbCacheDir: normalizePath(dir) });
    return { ...(await services.thumbs.stats()), moved };
  });

  // --- index / search --------------------------------------------------------
  handle("index:scan", async (args) => {
    const roots = args.roots?.length ? args.roots : collectAllowedRoots();
    if (!roots.length) throw new Error("インデックス対象のフォルダがありません");
    const settings = readSettings(services.db);
    const results = [];
    for (const r of roots) {
      const res = await scanRoot(services.db, r, {
        maxFiles: settings.scanLimit,
        onProgress: (p) => send("index:progress", p),
      });
      results.push(res);
    }
    send("index:progress", { done: true, summary: results });
    return { results, counts: services.db.countsByKind() };
  });
  handle("index:stats", async () => ({
    counts: services.db.countsByKind(),
    scanStates: services.db.scanStates(),
    tags: services.db.allTags(),
  }));
  handle("search:query", async (args) => services.db.search(args.query || {}));
  handle("duplicates:find", async (args) => {
    const roots = args.roots?.length ? args.roots : collectAllowedRoots();
    return findDuplicates(services.db, roots, { minSize: args.minSize || 1024, onProgress: (p) => send("duplicates:progress", p) });
  });

  // --- workspaces / smart views / tags --------------------------------------
  handle("ws:save", async (ws) => {
    const workspace = { ...ws, createdAt: ws.createdAt || Date.now() };
    services.db.saveWorkspace(workspace);
    return services.db.getWorkspaces();
  });
  handle("ws:delete", async (args) => {
    services.db.deleteWorkspace(args.id);
    return services.db.getWorkspaces();
  });
  handle("ws:reorder", async (args) => {
    services.db.reorderWorkspaces((args.ids || []).filter(Boolean));
    return services.db.getWorkspaces();
  });
  handle("sv:save", async (view) => {
    services.db.saveSmartView(view);
    return services.db.getSmartViews();
  });
  handle("sv:delete", async (args) => {
    services.db.deleteSmartView(args.id);
    return services.db.getSmartViews();
  });
  handle("tags:set", async (args) => {
    let added = 0;
    for (const p of args.paths) {
      if (services.db.setTag(p, args.tag, args.source || "user", args.confidence ?? null)) added++;
    }
    if (!added) throw new Error("このタグは追加できません（1〜40文字で、文字か数字を含めてください）");
    return services.db.tagsFor(args.paths);
  });
  handle("tags:remove", async (args) => {
    for (const p of args.paths) services.db.removeTag(p, args.tag, args.source || "user");
    return services.db.tagsFor(args.paths);
  });
  handle("tags:for", async (args) => services.db.tagsFor(args.paths || []));
  handle("tags:list", async () => services.db.allTags());
  handle("insight:get", async (args) => services.db.insightFor(args.path));

  // --- operations ------------------------------------------------------------
  handle("ops:list", async () => services.db.listOperations(200));
  // Undo only needs the exact directories recorded in the operation itself: an AI action
  // can run in a folder that is not part of any registered workspace.
  const rootsForUndo = (op) => {
    const roots = collectAllowedRoots();
    for (const step of op?.undo?.steps || []) {
      for (const p of [step.from, step.to, step.target]) if (p) roots.push(path.dirname(p));
    }
    return [...new Set(roots)];
  };
  handle("ops:undo", async (args) => {
    const op = services.db.listOperations(500).find((o) => o.id === args.id);
    const res = await undoOperation(services.db, op, { allowedRoots: rootsForUndo(op) });
    fsSvc.clearCaches();
    return res;
  });
  handle("ops:redo", async (args) => {
    const op = services.db.listOperations(500).find((o) => o.id === args.id);
    const res = await redoOperation(services.db, op, { allowedRoots: rootsForUndo(op) });
    fsSvc.clearCaches();
    return res;
  });

  // --- AI providers ----------------------------------------------------------
  handle("ai:providers", async () => providerConfigs());
  handle("ai:presets", async () => PROVIDER_PRESETS);
  handle("ai:provider:save", async (args) => {
    const cfg = { ...args.config };
    if (!cfg.id) cfg.id = newId("prov");
    cfg.endpoint = normalizeEndpoint(cfg.endpoint);
    cfg.capabilities = capabilitiesFor(cfg.model, cfg.capabilities);
    services.db.saveProvider(cfg);
    if (typeof args.apiKey === "string" && args.apiKey.length) {
      services.credentials.set(cfg.id, args.apiKey);
    }
    return providerConfigs();
  });
  handle("ai:provider:delete", async (args) => {
    services.db.deleteProvider(args.id);
    return providerConfigs();
  });
  handle("ai:provider:test", async (args) => {
    const provider = await resolveProvider(args.id);
    const result = await provider.test();
    return { ...result, provider: provider.label };
  });
  handle("ai:provider:models", async (args) => {
    const provider = await resolveProvider(args.id);
    return provider.listModels();
  });

  // --- AI actions ------------------------------------------------------------
  handle("ai:chat", async (args) => {
    const provider = await resolveProvider(args.providerId);
    const tools = toolRunner(args.context?.roots || (args.context?.path ? [args.context.path] : []), {
      allowWrite: true,
    });
    // Write tools only queue validated operations; nothing is changed until the user
    // approves them (the renderer sends them back to ai:organize:execute).
    const result = await runChat({ provider, messages: args.messages || [], tools, context: args.context });
    return { ...result, actions: result.actions || [] };
  });

  handle("ai:propose", async (args) => {
    const provider = await resolveProvider(args.providerId);
    const dir = normalizePath(args.root);
    let entries;
    if (args.paths?.length) entries = await fsSvc.statPaths(args.paths);
    else entries = (await fsSvc.listFolder(dir, { offset: 0, limit: 4000, sort: "name", order: "asc" })).entries;
    const proposal = await proposeOrganization({
      provider,
      root: dir,
      entries,
      instruction: args.instruction,
    });
    return {
      ...proposal,
      id: newId("proposal"),
      allowedRoots: collectAllowedRoots([dir]),
    };
  });

  handle("ai:analyze", async (args) => {
    const provider = await resolveProvider(args.providerId);
    const files = await Promise.all(
      (args.files || []).map(async (f) => {
        if (f.imageFacts || !/^image\//.test(mimeOf(f.path))) return f;
        const facts = await imageFacts(f.path);
        return facts ? { ...f, imageFacts: facts } : f;
      }),
    );
    const results = await analyzeFiles({
      provider,
      files,
      onProgress: (p) => send("ai:progress", p),
    });
    for (const r of results) {
      if (!r.ok) continue;
      const tags = cleanAiTags(r.tags);
      r.tags = tags;
      services.db.setInsight(r.path, {
        summary: r.summary,
        tags,
        model: r.model,
        confidence: r.confidence,
      });
      for (const tag of tags) services.db.setTag(r.path, tag, "ai", r.confidence);
      if (tags.length) services.db.setTag(r.path, "AI解析済み", "ai", 1);
    }
    return { results, tags: services.db.allTags() };
  });

  handle("ai:nlsearch", async (args) => {
    const provider = await resolveProvider(args.providerId);
    const parsed = await naturalLanguageSearch({ provider, query: args.query });
    const roots = args.roots?.length ? args.roots : collectAllowedRoots();
    const results = services.db.search({ ...parsed.query, roots, limit: 2000 });
    return { ...parsed, results, count: results.length };
  });

  handle("ai:organize:execute", async (args) => {
    const allowedRoots = collectAllowedRoots([args.root].filter(Boolean));
    const planned = await planOperations(args.operations || [], { allowedRoots });
    const outcome = await executePlanned(planned, {
      shell,
      db: services.db,
      title: args.title || "AI整理",
    });
    fsSvc.clearCaches();
    // The operation history lives in the database; this human-readable log goes to
    // <userData>/logs so nothing is written into the user's folders.
    void appendLog(
      "operations.log",
      JSON.stringify({
        title: args.title || "AI整理",
        root: args.root || null,
        planned: planned.length,
        ok: outcome.okCount,
        failed: outcome.failCount,
        at: new Date().toISOString(),
      }),
    );
    return { ...outcome, entryId: outcome.entry.id, planned };
  });

  // --- window chrome ---------------------------------------------------------
  handle("win:minimize", async () => {
    services.win?.minimize();
    return true;
  });
  handle("win:toggleMaximize", async () => {
    const win = services.win;
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  handle("win:close", async () => {
    services.win?.close();
    return true;
  });
  handle("win:pos", async () => {
    const win = services.win;
    if (!win || win.isDestroyed()) return null;
    try {
      return glassGeometry(win);
    } catch {
      return null;
    }
  });
  handle("win:state", async () => ({
    maximized: Boolean(services.win?.isMaximized()),
    fullscreen: Boolean(services.win?.isFullScreen()),
  }));

  // --- auto update -----------------------------------------------------------
  // A 404 or a timeout can be served from the HTTP cache long after GitHub has
  // the release page, so a failed check retries once with a clean cache.
  async function checkForUpdates(reason) {
    // Clear the HTTP cache first so a stale "latest.yml" cannot make an older
    // build report itself as the latest version.
    try {
      await session.defaultSession.clearCache();
    } catch {
      /* cache clear is best-effort */
    }
    try {
      return await autoUpdater.checkForUpdates();
    } catch (err) {
      await appendLog("update.log", `${new Date().toISOString()} check failed (${reason}): ${err?.message || err}`);
      try {
        await session.defaultSession.clearCache();
      } catch {
        /* cache clear is best-effort */
      }
      try {
        return await autoUpdater.checkForUpdates();
      } catch (err2) {
        await appendLog("update.log", `${new Date().toISOString()} check failed after cache clear: ${err2?.message || err2}`);
        throw err2;
      }
    }
  }

  handle("app:checkUpdate", async () => {
    if (!app.isPackaged) return { status: "dev", message: "開発モードでは更新チェックは無効です" };
    try {
      const res = await checkForUpdates("manual");
      return {
        status: "checked",
        version: res?.updateInfo?.version || null,
        isUpdateAvailable: Boolean(res?.isUpdateAvailable),
      };
    } catch (err) {
      return { status: "error", message: err?.message || String(err) };
    }
  });
  handle("app:installUpdate", async () => {
    autoUpdater.quitAndInstall();
    return true;
  });

  // --- misc ------------------------------------------------------------------
  handle("app:openDataDir", async () => {
    await fsp.mkdir(root, { recursive: true });
    shell.openPath(root);
    return true;
  });
  handle("app:openLogsDir", async () => {
    await fsp.mkdir(userPath("logs"), { recursive: true });
    shell.openPath(userPath("logs"));
    return true;
  });
  handle("app:launchRust", async () => {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, "rust", "ai-file-studio.exe")]
      : [path.join(__dirname, "..", "rust", "target", "release", "ai-file-studio.exe")];
    let exe = null;
    for (const candidate of candidates) {
      try {
        await fsp.access(candidate);
        exe = candidate;
        break;
      } catch {
        // try next candidate
      }
    }
    if (!exe) {
      return { ok: false, message: "Rust版が見つかりません。このバージョンには同梱されていません。" };
    }
    try {
      const child = spawn(exe, [], { detached: true, stdio: "ignore", cwd: path.dirname(exe) });
      child.unref();
      return { ok: true, path: exe };
    } catch (err) {
      return { ok: false, message: `Rust版を起動できませんでした: ${err?.message || err}` };
    }
  });
  handle("app:defaults", async () => DEFAULT_SETTINGS);
  handle("app:openExternal", async (args) => {
    const url = String(args?.url || "");
    if (!/^https?:\/\//i.test(url)) throw new Error("URLが不正です");
    await shell.openExternal(url);
    return true;
  });
  handle("app:notify", async (args) => {
    if (!Notification.isSupported()) return false;
    const title = String(args?.title || "Ekona");
    const body = String(args?.body || "");
    const note = new Notification({ title, body });
    note.on("click", () => {
      if (services.win && !services.win.isDestroyed()) {
        services.win.show();
        services.win.focus();
      }
    });
    note.show();
    return true;
  });

  // --- calendar integrations (Google Calendar / Notion) ---------------------
  handle("integrations:status", async () => services.integrations.status());
  handle("integrations:google:save", async (args) => services.integrations.saveGoogle(args || {}));
  handle("integrations:google:connect", async (args) => services.integrations.connectGoogle(args || {}));
  handle("integrations:google:disconnect", async () => services.integrations.disconnectGoogle());
  handle("integrations:notion:save", async (args) => services.integrations.saveNotion(args || {}));
  handle("integrations:notion:databases", async (args) => services.integrations.notionDatabases(args || {}));
  handle("integrations:events", async (args) => services.integrations.events(args || {}));

  // --- LAN API (iOS app) -----------------------------------------------------
  handle("lan:status", async () => lanStatus());
  handle("lan:set", async (args) => {
    const patch = {};
    if (typeof args?.enabled === "boolean") patch.lanEnabled = args.enabled;
    const port = Number(args?.port);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) patch.lanPort = port;
    const current = readSettings(services.db);
    if (patch.lanEnabled && !(patch.lanToken || current.lanToken)) {
      patch.lanToken = crypto.randomBytes(16).toString("hex");
    }
    if (Object.keys(patch).length) writeSettings(services.db, patch);
    await syncLanApi();
    return lanStatus();
  });
  handle("lan:rotateToken", async () => {
    writeSettings(services.db, { lanToken: crypto.randomBytes(16).toString("hex") });
    await syncLanApi();
    return lanStatus();
  });
  handle("sys:stats", async (args) => {
    const ramTotal = os.totalmem();
    // The NPU counter helper is a PowerShell process that samples once every 2 s.
    // Only run it while the AI panel (which shows the NPU %) asks for it; the status
    // bar polls every 3 s for RAM only and must not keep that process alive.
    const wantNpu = Boolean(args?.npu);
    if (wantNpu) {
      npuMonitor.lastRequest = Date.now();
      startNpuMonitor();
    } else if (npuMonitor.proc && Date.now() - npuMonitor.lastRequest > 30000) {
      try {
        npuMonitor.proc.kill();
      } catch {
        /* already gone */
      }
    }
    // Sum the working set of every process the app owns (main + renderer + GPU +
    // utility). The OS "RAM used" line alone does not tell the user how much
    // this app consumes.
    const metrics = app.getAppMetrics();
    const appMemoryKB = metrics.reduce((sum, m) => sum + (m.memory?.workingSetSize || 0), 0);
    return {
      ramTotal,
      ramUsed: ramTotal - os.freemem(),
      npu: wantNpu ? npuMonitor.latest : null,
      appMemoryKB,
      processCount: metrics.length,
    };
  });
}

// ---------------------------------------------------------------- window
const WINDOW_STATE_KEY = "window";

/** Previous window bounds, dropped when they no longer land on any display. */
function readWindowState() {
  try {
    const saved = services.db?.getSetting(WINDOW_STATE_KEY, null);
    if (!saved || typeof saved !== "object") return null;
    const width = Math.max(1040, Number(saved.width) || 0);
    const height = Math.max(640, Number(saved.height) || 0);
    const maximized = Boolean(saved.maximized);
    const x = Number.isFinite(saved.x) ? Number(saved.x) : null;
    const y = Number.isFinite(saved.y) ? Number(saved.y) : null;
    if (x === null || y === null) return { width, height, maximized };
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return x < a.x + a.width - 80 && x + width > a.x + 80 && y < a.y + a.height - 40 && y + height > a.y + 40;
    });
    return visible ? { x, y, width, height, maximized } : { width, height, maximized };
  } catch {
    return null;
  }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed() || !services.db) return;
  try {
    const b = win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds();
    services.db.setSetting(WINDOW_STATE_KEY, {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: win.isMaximized(),
    });
  } catch {
    /* window state is best-effort */
  }
}

// Read the Windows wallpaper display style (HKCU\Control Panel\Desktop):
// 10 = fill, 22 = span across all monitors, 6 = fit, 2 = stretch, 0 = center/tile.
// "reg query" is a synchronous child process, so cache the result for a few seconds.
// Running it per window move made dragging the glass window stutter.
let wallpaperStyleCache = { at: 0, value: { style: 10, tile: false } };
function readWallpaperStyle() {
  if (Date.now() - wallpaperStyleCache.at < 10000) return wallpaperStyleCache.value;
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Control Panel\\Desktop"], {
      windowsHide: true,
      encoding: "utf8",
    });
    const style = /WallpaperStyle\s+REG_SZ\s+(\d+)/.exec(out);
    const tile = /TileWallpaper\s+REG_SZ\s+(\d+)/.exec(out);
    const value = { style: style ? Number(style[1]) : 10, tile: tile ? tile[1] === "1" : false };
    wallpaperStyleCache = { at: Date.now(), value };
    return value;
  } catch {
    return wallpaperStyleCache.value;
  }
}

// Geometry for the liquid-glass wallpaper fallback, in physical pixels.
// Windows can span one wallpaper across every monitor, so the page needs the
// window, its display, and the whole virtual desktop to place the image right.
function glassGeometry(win, withStyle = true) {
  const cb = win.getContentBounds();
  const d = screen.getDisplayMatching(cb);
  const toPhys = (r, w) => {
    try {
      return screen.dipToScreenRect(w, r);
    } catch {
      const s = d.scaleFactor || 1;
      return {
        x: Math.round(r.x * s),
        y: Math.round(r.y * s),
        width: Math.round(r.width * s),
        height: Math.round(r.height * s),
      };
    }
  };
  const wp = toPhys(cb, win);
  const dp = toPhys(d.bounds, win);
  let vx = dp.x;
  let vy = dp.y;
  let vx2 = dp.x + dp.width;
  let vy2 = dp.y + dp.height;
  for (const disp of screen.getAllDisplays()) {
    const r = disp.id === d.id ? dp : toPhys(disp.bounds, null);
    vx = Math.min(vx, r.x);
    vy = Math.min(vy, r.y);
    vx2 = Math.max(vx2, r.x + r.width);
    vy2 = Math.max(vy2, r.y + r.height);
  }
  const { style, tile } = withStyle ? readWallpaperStyle() : { style: 10, tile: false };
  return {
    wx: wp.x,
    wy: wp.y,
    dx: dp.x,
    dy: dp.y,
    dw: dp.width,
    dh: dp.height,
    vx,
    vy,
    vw: vx2 - vx,
    vh: vy2 - vy,
    scale: d.scaleFactor || 1,
    style,
    tile,
  };
}

// Liquid glass shows the real desktop (other windows too) through the Windows
// acrylic material while the window has focus. Windows turns acrylic off when the
// window loses focus, so the page then paints the desktop wallpaper itself (see
// App.tsx) to keep the same look. Other themes keep an opaque dark backdrop.
const appliedWindowThemes = new WeakMap();

function applyWindowTheme(win, theme, { force = false } = {}) {
  if (!win || win.isDestroyed()) return;
  // Every call repaints the window backdrop. Calling it again with the same theme
  // made the liquid glass blink, so skip repeats unless a state change needs them.
  if (!force && appliedWindowThemes.get(win) === theme) return;
  appliedWindowThemes.set(win, theme);
  const glass = theme === "glass";
  try {
    win.setBackgroundColor(glass ? "#00000000" : "#0d0f13");
  } catch {
    /* theme is best-effort */
  }
  if (process.platform === "win32" && typeof win.setBackgroundMaterial === "function") {
    try {
      win.setBackgroundMaterial(glass ? "acrylic" : "none");
    } catch {
      /* older Windows builds reject the material */
    }
  }
}

function appIconPath() {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, "icon.ico"), path.join(process.resourcesPath, "icon.png"), path.join(process.resourcesPath, "build", "icon.ico"), path.join(process.resourcesPath, "build", "icon.png")]
    : [path.join(__dirname, "..", "build", "icon.ico"), path.join(__dirname, "..", "build", "icon.png")];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return undefined;
}

/** Always-on-top mini player window for video/audio (one at a time). */
let miniPlayerWin = null;
/** Folder playlist (video or audio paths) handed to the mini player window. */
let miniPlayerPlaylist = [];
/** Last position/size of the mini player per kind, kept for this run. */
const miniPlayerBounds = {};

function createWindow() {
  const saved = readWindowState();
  let startTheme = "dark";
  try {
    startTheme = readSettings(services.db).theme || "dark";
  } catch {
    /* default theme */
  }
  const startGlass = startTheme === "glass";
  const win = new BrowserWindow({
    width: saved?.width ?? 1500,
    height: saved?.height ?? 940,
    ...(saved?.x !== undefined && saved?.x !== null && saved?.y !== undefined && saved?.y !== null
      ? { x: saved.x, y: saved.y }
      : {}),
    minWidth: 1040,
    minHeight: 640,
    // Do NOT set transparent: true here. On Windows Electron then drops
    // WS_THICKFRAME, and the window stops being handled as a normal window:
    // no Aero Snap, no drag/double-click maximize, no proper placement.
    // Acrylic shows the real desktop (other windows too) behind an all-zero
    // background color without the transparent-window path.
    backgroundColor: startGlass ? "#00000000" : "#0d0f13",
    // Only the glass theme wants the system acrylic backdrop.
    ...(process.platform === "win32" ? { backgroundMaterial: startGlass ? "acrylic" : "none" } : {}),
    show: false,
    title: "Ekona",
    icon: appIconPath(),
    // Frameless: the app draws its own title bar and caption buttons, so the window
    // never shows the stock Windows chrome / a default tab strip.
    frame: false,
    thickFrame: true,
    roundedCorners: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      spellcheck: false,
      // The PDF pane shows files in a <iframe>; Chromium only renders PDFs there when
      // its built-in viewer (a plugin) is enabled. Without this the frame stays blank.
      plugins: true,
    },
  });
  services.win = win;
  Menu.setApplicationMenu(null);
  win.setMenuBarVisibility(false);
  if (saved?.maximized) win.maximize();
  win.once("ready-to-show", () => {
    applyWindowTheme(win, startTheme);
    win.show();
  });

  // Remember the last window size/position (debounced while dragging).
  let saveTimer = null;
  const queueWindowSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowState(win), 400);
  };
  win.on("resize", queueWindowSave);
  win.on("move", queueWindowSave);
  win.on("maximize", queueWindowSave);
  win.on("unmaximize", queueWindowSave);
  win.on("close", () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveWindowState(win);
  });

  // Send the window's screen position so the glass backdrop can be aligned to the
  // desktop (parallax): moving the window then shows a different slice of the
  // wallpaper in real time.
  let posTimer = null;
  const sendWindowPos = () => {
    if (posTimer) return;
    posTimer = setTimeout(() => {
      posTimer = null;
      if (win.isDestroyed()) return;
      try {
        // Only the window's own physical position is needed to slide the backdrop.
        // The full glassGeometry() also runs "reg query" synchronously for the
        // wallpaper style, which stalled the main process during a window drag.
        const cb = win.getContentBounds();
        const d = screen.getDisplayMatching(cb);
        let p;
        try {
          p = screen.dipToScreenRect(win, cb);
        } catch {
          const s = d.scaleFactor || 1;
          p = { x: Math.round(cb.x * s), y: Math.round(cb.y * s) };
        }
        send("window:pos", { wx: p.x, wy: p.y });
      } catch {
        /* best-effort */
      }
    }, 8);
  };
  win.on("move", sendWindowPos);
  win.on("resize", sendWindowPos);
  // Fullscreen / maximize transitions do not always emit a plain "resize", so
  // re-send the position there too; otherwise the glass backdrop keeps stale
  // coordinates (or never recovers) after toggling fullscreen.
  win.on("maximize", sendWindowPos);
  win.on("unmaximize", () => { sendWindowPos(); try { win.focus(); } catch {} });
  win.on("enter-full-screen", sendWindowPos);
  win.on("leave-full-screen", () => { sendWindowPos(); try { win.focus(); } catch {} });
  win.once("ready-to-show", () => {
    setTimeout(sendWindowPos, 0);
  });

  const pushWinState = () =>
    send("win:state", { maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
  win.on("maximize", pushWinState);
  win.on("unmaximize", pushWinState);
  win.on("enter-full-screen", pushWinState);
  win.on("leave-full-screen", pushWinState);

  // Windows drops the acrylic backdrop on some state changes (maximize, Aero
  // Snap, fullscreen enter/leave). Re-apply it once, after the window state has
  // settled. Focus, resize and move are left alone, and nothing runs on a timer:
  // each extra call repainted the backdrop and made the glass theme blink.
  const refreshBackdrop = (force = false) => {
    const current = readSettings(services.db).theme || "dark";
    if (current !== "glass") return;
    applyWindowTheme(win, current, { force });
  };
  let backdropTimer = null;
  let backdropTimer2 = null;
  const refreshBackdropSoon = () => {
    if (backdropTimer) clearTimeout(backdropTimer);
    if (backdropTimer2) clearTimeout(backdropTimer2);
    // Fullscreen/maximize transitions can swallow a single acrylic call, which left
    // the transparent glass window black after leaving fullscreen. Apply twice:
    // once after the transition settles and once more shortly after.
    backdropTimer = setTimeout(() => {
      refreshBackdrop(true);
      backdropTimer2 = setTimeout(() => refreshBackdrop(true), 350);
    }, 120);
  };
  for (const ev of [
    "maximize",
    "unmaximize",
    "restore",
    "enter-full-screen",
    "leave-full-screen",
    // Video / element fullscreen also changes the window state and drops the backdrop.
    "enter-html-full-screen",
    "leave-html-full-screen",
  ]) {
    win.on(ev, refreshBackdropSoon);
  }
  // Windows turns acrylic off while the window is inactive; the page paints the
  // wallpaper instead then. Restore acrylic as soon as the window regains focus.
  // Only re-apply after an actual blur, so focus events that fire without the
  // window having lost acrylic (which made the glass blink) are ignored.
  let glassWasInactive = !win.isFocused();
  win.on("blur", () => { glassWasInactive = true; });
  win.on("focus", () => {
    if (!glassWasInactive) return;
    glassWasInactive = false;
    let current = "dark";
    try {
      current = readSettings(services.db).theme || "dark";
    } catch {
      /* ignore */
    }
    if (current === "glass") applyWindowTheme(win, current, { force: true });
  });
  // Windows can drop acrylic without a state event (virtual desktop switch, DWM
  // reset, battery saver toggle). Re-apply once after the window has been visible
  // for a moment if the glass is still on; the page keeps its own capture, so a
  // missed re-apply no longer leaves the window without a backdrop.
  win.once("show", () => {
    setTimeout(() => {
      if (win.isDestroyed()) return;
      let current = "dark";
      try {
        current = readSettings(services.db).theme || "dark";
      } catch {
        /* ignore */
      }
      if (current === "glass" && win.isFocused()) applyWindowTheme(win, current, { force: true });
    }, 500);
  });
  win.on("closed", () => {
    if (backdropTimer) clearTimeout(backdropTimer);
    if (backdropTimer2) clearTimeout(backdropTimer2);
  });

  win.webContents.on("before-input-event", (_e, input) => {
    if (input.key === "F12" && input.type === "keyDown") win.webContents.toggleDevTools();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl).catch(() => {
      setTimeout(() => win.loadURL(devUrl).catch(() => {}), 800);
    });
  } else {
    win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  win.on("closed", () => {
    services.win = null;
  });
  win.on("closed", () => {
    try {
      if (miniPlayerWin && !miniPlayerWin.isDestroyed()) miniPlayerWin.close();
    } catch {
      /* already gone */
    }
  });
}

// ---------------------------------------------------------------- lifecycle
app.on("before-quit", () => {
  try {
    npuMonitor.proc?.kill();
  } catch {}
  void lan?.stop();
});

app.whenReady().then(async () => {
  root = app.getPath("userData");
  await fsp.mkdir(root, { recursive: true });
  await fsp.mkdir(userPath("logs"), { recursive: true });
  // Older builds wrote the monitor helper into the data folder itself.
  for (const legacy of ["npu-monitor.ps1", "npu-luid.txt"]) {
    await fsp.rm(userPath(legacy), { force: true }).catch(() => {});
  }

  services.db = await new StudioDb(userPath("index.sqlite")).init();
  services.credentials = makeCredentialStore(services.db);
  services.integrations = makeIntegrations(services.db);
  const cacheDir = readSettings(services.db).thumbCacheDir || userPath("thumbnails");
  services.thumbs = new ThumbnailService(cacheDir);
  try {
    await services.thumbs.ensureDir();
  } catch {
    // A removed drive or a read-only folder must not stop the app from starting.
    services.thumbs = new ThumbnailService(userPath("thumbnails"));
    await services.thumbs.ensureDir();
  }

  await syncLanApi();
  registerMediaProtocol();
  registerIpc();
  createWindow();

  // --- auto update (GitHub releases) ----------------------------------------
  if (app.isPackaged) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on("checking-for-update", () => send("update:status", { status: "checking" }));
    autoUpdater.on("update-available", (info) => send("update:status", { status: "available", version: info?.version }));
    autoUpdater.on("update-not-available", (info) => send("update:status", { status: "not-available", version: info?.version }));
    autoUpdater.on("download-progress", (p) => send("update:status", { status: "downloading", percent: Math.round(p?.percent || 0) }));
    autoUpdater.on("update-downloaded", (info) => send("update:status", { status: "downloaded", version: info?.version }));
    let downloadRetried = false;
    autoUpdater.on("error", (err) => {
      const msg = err?.message || String(err);
      // A 404 or a stale cache entry during download must not strand the user on the
      // old version. Clear the HTTP cache and retry the download once.
      if (!downloadRetried && /Cannot download|status 404|404/.test(msg)) {
        downloadRetried = true;
        void (async () => {
          try {
            await session.defaultSession.clearCache();
          } catch {
            /* best-effort */
          }
          await new Promise((r) => setTimeout(r, 2000));
          try {
            await autoUpdater.downloadUpdate();
          } catch (e) {
            send("update:status", { status: "error", message: (e?.message || String(e)) });
          }
        })();
        return;
      }
      send("update:status", { status: "error", message: msg });
    });
    // Delay the first check so startup is not blocked.
    setTimeout(() => {
      checkForUpdates("startup").catch(() => {
        /* the failure is already in update.log and reaches the UI as an event */
      });
    }, 15000);
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((err) => {
  console.error("Fatal startup error:", err);
  dialog.showErrorBox("Ekona を起動できませんでした", String(err?.stack || err));
  app.quit();
});

app.on("window-all-closed", () => {
  if (services.db) services.db.persistNow();
  if (process.platform !== "darwin") app.quit();
});

process.on("uncaughtException", (err) => {
  console.error("[uncaught]", err);
});
process.on("unhandledRejection", (err) => {
  console.error("[unhandled]", err);
});

export { isDev };
