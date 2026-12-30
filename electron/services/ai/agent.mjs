// Agent orchestration: read-only tool loop for chat, structured proposals for organizing,
// per-file multimodal analysis, and natural-language → structured search.
import fs from "node:fs";
import path from "node:path";
import { ProviderError, capabilitiesFor, extractJson, imagePart } from "./providers.mjs";
import { assertAllowed, isInside, normalizePath } from "../operations.mjs";
import { kindOf, mimeOf } from "../kinds.mjs";
import { imageFacts } from "./local-vision.mjs";
import { cleanAiTags } from "../db.mjs";

const SYSTEM_PROMPT = `あなたは「Ekona」に内蔵されたファイル管理アシスタントです。
ユーザーのWindows PC内のファイルを、ローカルのインデックスとツールを通じて調べます。

厳守ルール:
- 実際にファイルを変更できるのは move_files / copy_files / create_folder / rename_file / trash_items ツールだけで、これらは「承認待ちの操作」を積むだけです。ユーザーが実行を押すまでファイルは変わりません。
- ツールを呼んだ直後に「移動しました」「完了しました」と書いてはいけません。「次の操作を用意しました」「実行ボタンで反映できます」と伝えてください。
- 削除・ゴミ箱への移動を頼まれたら trash_items を使います（完全削除はできません）。空になったフォルダの削除も trash_items で指定します。削除はユーザーが明示的に頼んだときだけ提案します。
- trash_items には実在するパスだけを渡すこと。フォルダ削除を頼まれたら、まず list_directory で実際のサブフォルダを確認し、存在しないパス（例: subfolder1）を書かないこと。
- ツールには絶対パスだけを渡し、操作可能フォルダの外を指定しないこと。
- move_files / copy_files の source でのみ「フォルダ*」のワイルドカードを使える（そのフォルダの中身すべて）。それ以外のツールやパスではワイルドカードを使わない。対象が不明なときは list_directory で実在するパスを確認してから渡すこと。
- フォルダ構造が不明なときは、推測したパスを使わず list_directory で実際のフォルダ名を確認してから move_files / copy_files を呼ぶこと。
- move_files / copy_files が rejected を返したら、諦めずに list_directory で実在するパスを確認し、正しい source（フォルダ末尾に * を付ける）で1回だけやり直すこと。
- move_files / copy_files は items を必ず {source, destination} オブジェクトの配列で渡す。destination は移動先フォルダの絶対パス。例: {"source":"L:\...\資料\*","destination":"L:\...\国語"}。destination を省略すると source の親フォルダを移動先と推定するが、明示指定を優先すること。
- 存在しないファイルや推測したパスを作らないこと。ツールの結果に無いパスは書かないこと。
- ファイル名だけでは内容が分からない場合は「推測」と明記すること。
- コードを書かないこと。Python・PowerShell・JavaScript などのスクリプトを回答に含めないこと（このアプリはコードを実行しません）。
- ファイル操作を頼まれたら、手順の説明やコードではなく、必ず move_files / copy_files / trash_items などのツールを呼ぶこと。ツールを呼ばない回答では確認カードが出ず、何も実行できません。
- ネイティブのツール呼び出しが使えない場合は、次の形のJSONだけを出力すること: {"name":"move_files","arguments":{"items":[{"source":"絶対パス","destination":"絶対パス"}]}}。削除は {"name":"trash_items","arguments":{"items":[{"source":"絶対パス"}]}}。存在しないツール名（delete_folders など）は使わないこと。
- 回答は日本語で、簡潔に。件数やサイズなど具体値を示すこと。
- ツールは必要なときだけ呼ぶこと。`;

function fmtSize(n = 0) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)}${units[i]}`;
}

function contextBlock(context) {
  if (!context) return "";
  const lines = ["# 現在の画面状態"];
  if (context.viewLabel) lines.push(`表示中: ${context.viewLabel}`);
  if (context.path) lines.push(`カレントフォルダ: ${context.path}`);
  if (context.roots?.length) lines.push(`対象フォルダ: ${context.roots.join(", ")}`);
  if (typeof context.total === "number") lines.push(`表示件数: ${context.total}件`);
  if (context.kindCounts) {
    const s = Object.entries(context.kindCounts)
      .map(([k, v]) => `${k}:${v}`)
      .join(", ");
    if (s) lines.push(`種類別: ${s}`);
  }
  if (context.selection?.length) {
    lines.push(`選択中のファイル(${context.selection.length}):`);
    for (const p of context.selection.slice(0, 12)) lines.push(`- ${p}`);
  }
  if (context.allowedRoots?.length) lines.push(`操作可能フォルダ: ${context.allowedRoots.join(", ")}`);
  return lines.join("\n");
}

/**
 * Small local models often print the tool call as JSON text instead of using the
 * tool_calls field. Recover those so the agent still queues the operation for the
 * user's approval — including the common case of a markdown answer that wraps one or
 * more ```json blocks, which used to be discarded as plain prose.
 */
function repairJsonEscapes(text) {
  const slash = String.fromCharCode(92);
  const valid = slash + '"' + "/bfnrtu";
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== slash) {
      out += ch;
      continue;
    }
    const nxt = text[i + 1] || "";
    if (nxt && valid.includes(nxt)) {
      out += ch + nxt;
      i++;
      continue;
    }
    // A lone backslash (Windows path written as C:\Users) breaks JSON.parse.
    out += slash + slash;
  }
  return out;
}

// Models often paste Windows paths into JSON with single backslashes ("C:
// Users\\name"). Escaping only the quoted path values keeps intended \\ pairs
// intact and avoids turning a path segment like \\new into a newline.
function escapeWindowsPaths(text) {
  const slash = String.fromCharCode(92);
  const quotedPath = new RegExp('"(?:[A-Za-z]:|' + slash + slash + ')[^"]*"', "g");
  return text.replace(quotedPath, (quoted) => {
    const inner = quoted.slice(1, -1);
    let out = "";
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] !== slash) {
        out += inner[i];
        continue;
      }
      out += slash + slash;
      if (inner[i + 1] === slash) i++;
    }
    return '"' + out + '"';
  });
}

/** Balanced-brace scan: weak local models often print a nested tool-call JSON inside prose. */
function jsonObjects(text) {
  const out = [];
  const src = String(text || "");
  for (let start = src.indexOf("{"); start >= 0; start = src.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < src.length; i++) {
      const ch = src[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          out.push(src.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return out;
}

/** Weak local models copy JSON examples with // comments and trailing commas. */
function stripJsonComments(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseLenientJson(text) {
  const cleaned = stripJsonComments(String(text || ""));
  try {
    return JSON.parse(cleaned);
  } catch {
    try {
      return JSON.parse(escapeWindowsPaths(cleaned));
    } catch {
      return null;
    }
  }
}

// Tool names weak models invent for the one destructive action we expose.
const TOOL_ALIASES = {
  delete: "trash_items",
  trash: "trash_items",
  remove: "trash_items",
  delete_folder: "trash_items",
  delete_folders: "trash_items",
  delete_file: "trash_items",
  delete_files: "trash_items",
  remove_folder: "trash_items",
  remove_folders: "trash_items",
  remove_files: "trash_items",
  trash_folder: "trash_items",
  trash_folders: "trash_items",
  trash_files: "trash_items",
};

/** Accepts items / folders / paths / files and turns them into trash_items arguments. */
function normalizeTrashArgs(raw) {
  const args = raw && typeof raw === "object" ? raw : {};
  const source = args.items ?? args.folders ?? args.paths ?? args.files ?? args.targets;
  const list = Array.isArray(source) ? source : source ? [source] : [];
  const items = list
    .map((item) => {
      if (typeof item === "string") return { source: item };
      if (!item || typeof item !== "object") return null;
      const target = item.source || item.path || item.folder || item.file || item.target;
      return target ? { source: target, reason: item.reason } : null;
    })
    .filter(Boolean);
  return { items, reason: args.reason };
}

function toolCallFromObject(text, known) {
  const body = String(text || "").trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  const obj = parseLenientJson(body);
  if (!obj) return null;
  const fn = obj?.function && typeof obj.function === "object" ? obj.function : obj;
  let name = fn?.name ?? fn?.tool;
  if (typeof name !== "string") return null;
  let rawArgs = fn?.arguments ?? fn?.parameters ?? fn?.args;
  if (rawArgs === undefined) {
    // {"name":"move_files","items":[...]} — the rest of the object is the arguments.
    const { name: _name, tool: _tool, ...rest } = fn;
    rawArgs = rest;
  }
  if (rawArgs === undefined || rawArgs === null) return null;
  const alias = TOOL_ALIASES[String(name).toLowerCase()];
  if (alias) {
    const args = typeof rawArgs === "string" ? parseLenientJson(rawArgs) || {} : rawArgs;
    name = alias;
    rawArgs = JSON.stringify(normalizeTrashArgs(args));
  }
  if (!known.has(name)) return null;
  return { name, arguments: typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs) };
}

function makeTextToolCall(parsed, index) {
  return {
    id: `call_text_${Date.now().toString(36)}_${index}`,
    type: "function",
    function: { name: parsed.name, arguments: parsed.arguments },
  };
}

/** Returns the recovered calls and the answer text with those JSON blocks removed. */
function implicitToolCalls(content, tools) {
  if (typeof content !== "string" || !content.trim() || !tools?.schemas?.length) {
    return { calls: [], text: content };
  }
  const known = new Set(tools.schemas.map((s) => s?.function?.name || s?.name));

  // The whole answer is one JSON tool call.
  const bare = content.trim().replace(/^```[a-zA-Z]*\s*/i, "").replace(/```$/, "").trim();
  const whole = toolCallFromObject(bare, known);
  if (whole) return { calls: [makeTextToolCall(whole, 0)], text: "" };

  const calls = [];
  let text = content;
  const fence = /```[a-zA-Z]*\s*\n?([\s\S]*?)```/g;
  let match;
  while ((match = fence.exec(content))) {
    const parsed = toolCallFromObject(match[1], known);
    if (!parsed) continue;
    calls.push(makeTextToolCall(parsed, calls.length));
    text = text.replace(match[0], "");
  }
  if (!calls.length) {
    for (const chunk of jsonObjects(content)) {
      const parsed = toolCallFromObject(chunk, known);
      if (!parsed) continue;
      calls.push(makeTextToolCall(parsed, calls.length));
      text = text.replace(chunk, "");
    }
  }
  return calls.length
    ? { calls, text: text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() }
    : { calls: [], text: content };
}

/** Weak local models say "moved" before approval, so the notice is always included. */
function approvalNote(text, actions) {
  const body = String(text || "").trim();
  if (!actions?.length) return body || "(応答がありませんでした)";
  const notice = `操作を${actions.length}件用意しました。「承認して実行」を押すまでファイルは変更されません。`;
  return body.includes("承認") ? body : `${notice}\n${body}`.trim();
}

/** A clear "move the contents of the 資料 folders one level up" request. */
const MOVE_VERB = /(移動|移し|移す|動かし|動かす|出し|出す|上げ|まとめ)/;
const MOVE_PARENT = /(直下|一つ上|1つ上|ひとつ上|親フォルダ|上位フォルダ|教科フォルダ)/;
function wantsMoveToParent(text) {
  const t = String(text || "");
  if (!/資料/.test(t)) return false;
  return MOVE_PARENT.test(t) || MOVE_VERB.test(t);
}

// "各教科の中のサブフォルダを削除して" — the local model often answers with a
// delete_folders JSON example full of invented paths. The app queues the real,
// empty subfolders instead (still behind the approval card).
const DELETE_VERB = /(削除|消し|消す|ゴミ箱|捨て)/;
const SUBFOLDER = /(サブフォルダ|サブディレクトリ|子フォルダ|下位フォルダ|中のフォルダ|内部のフォルダ)/;
function wantsDeleteSubfolders(text) {
  const t = String(text || "");
  return SUBFOLDER.test(t) && DELETE_VERB.test(t);
}

export async function runChat({ provider, messages, tools, context, maxSteps = 4 }) {
  const convo = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "system", content: contextBlock(context) },
    ...messages.slice(-16).map((m) => ({ role: m.role, content: m.content })),
  ];
  const trace = [];
  const files = new Set();
  const executed = new Set();
  const actions = [];
  const actionKeys = new Set();
  const userText =
    messages
      .filter((m) => m.role === "user")
      .slice(-1)[0]?.content || "";
  let fallbackQueued = false;
  let fallbackKind = null;

  const collectActions = () => {
    for (const action of tools.drainActions?.() || []) {
      const key = `${action.type}|${action.source || ""}|${action.destination}`.toLowerCase();
      if (actionKeys.has(key)) continue;
      actionKeys.add(key);
      actions.push(action);
    }
  };

  // Weak local models answer an unambiguous file request with prose
  // ("直下へしました") and never call a tool, so no approval card appears.
  // Queue the same operation deterministically; it still needs approval.
  const queueFallbackMove = async () => {
    if (actions.length || fallbackQueued) return;
    if (!wantsMoveToParent(userText)) return;
    const canWrite = Boolean(
      tools.schemas?.some?.((s) => (s?.function?.name || s?.name) === "move_files"),
    );
    if (!canWrite) return;
    const roots = context?.roots?.length ? context.roots : context?.path ? [context.path] : [];
    for (const root of roots) {
      const source = path.join(root, "*", "資料*", "*");
      const result = await tools.run(
        "move_files",
        JSON.stringify({
          items: [{ source, reason: "資料フォルダの中身を教科フォルダ直下へ移動" }],
        }),
      );
      trace.push({ name: "move_files", args: { source }, result: summarizeForTrace(result) });
      collectActions();
      if (actions.length) {
        fallbackQueued = true;
        fallbackKind = "move";
        return;
      }
    }
  };

  // Queue every empty subfolder one or two levels below the current folders. Only
  // folders whose listing is empty are included, and nothing runs without approval.
  const queueFallbackTrash = async () => {
    if (actions.length || fallbackQueued) return;
    if (!wantsDeleteSubfolders(userText)) return;
    const canWrite = Boolean(
      tools.schemas?.some?.((s) => (s?.function?.name || s?.name) === "trash_items"),
    );
    if (!canWrite) return;
    const roots = context?.roots?.length ? context.roots : context?.path ? [context.path] : [];
    const seen = new Set();
    const candidates = [];
    const list = async (dir, limit = 500) => {
      const res = await tools.run("list_directory", JSON.stringify({ path: dir, limit }));
      return res && !res.error && Array.isArray(res.entries) ? res : null;
    };
    const isEmpty = async (dir) => {
      const res = await list(dir, 1);
      return Boolean(res) && Number(res.total) === 0;
    };
    const add = (dir) => {
      const key = String(dir).toLowerCase();
      if (seen.has(key) || candidates.length >= 400) return;
      seen.add(key);
      candidates.push(dir);
    };
    for (const root of roots) {
      const top = await list(root);
      if (!top) continue;
      for (const dir of top.entries.filter((e) => e.type === "folder").slice(0, 80)) {
        if (await isEmpty(dir.path)) {
          add(dir.path);
          continue;
        }
        const inner = await list(dir.path);
        if (!inner) continue;
        for (const child of inner.entries.filter((e) => e.type === "folder").slice(0, 80)) {
          if (candidates.length >= 400) break;
          if (await isEmpty(child.path)) add(child.path);
        }
      }
    }
    if (!candidates.length) return;
    const result = await tools.run(
      "trash_items",
      JSON.stringify({ items: candidates.map((source) => ({ source, reason: "空のサブフォルダ" })) }),
    );
    trace.push({ name: "trash_items", args: { count: candidates.length }, result: summarizeForTrace(result) });
    collectActions();
    if (actions.length) {
      fallbackQueued = true;
      fallbackKind = "trash";
    }
  };

  for (let step = 0; step < maxSteps; step++) {
    const res = await provider.chat({
      messages: convo,
      tools: provider.capabilities.tools ? tools.schemas : undefined,
      temperature: provider.config.temperature ?? 0.2,
      maxTokens: provider.config.maxTokens ?? 1200,
    });
    const nativeCalls = res.toolCalls?.length ? res.toolCalls : [];
    const parsed = nativeCalls.length
      ? { calls: nativeCalls, text: res.content || "" }
      : implicitToolCalls(res.content, tools);
    const calls = parsed.calls;
    if (calls.length) {
      const fromText = nativeCalls.length === 0;
      if (fromText) convo.push({ role: "assistant", content: parsed.text || "（操作を用意します）" });
      else convo.push({ role: "assistant", content: res.content || "", tool_calls: calls });
      const replies = [];
      for (const call of calls.slice(0, 4)) {
        const name = call.function?.name;
        const args = call.function?.arguments;
        // Weak local models can repeat the same read-only call forever; the result
        // is already in the conversation, so ask them to answer instead.
        const signature = `${name}|${args}`;
        const result = executed.has(signature)
          ? { error: "同じツールを同じ引数で既に実行済みです。この結果を踏まえて回答してください。" }
          : await tools.run(name, args);
        executed.add(signature);
        collectActions();
        trace.push({ name, args: safeParse(args), result: summarizeForTrace(result) });
        for (const f of tools.extractFiles(result)) files.add(f);
        replies.push({ name, result });
        if (!fromText) convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12000) });
      }
      // Text-parsed calls arrive from models without a native tool-calling API, so the
      // results go back as a normal user message instead of tool_calls/tool role pairs.
      if (fromText) {
        convo.push({
          role: "user",
          content: `ツール実行結果（JSON）:\n${replies
            .map((r) => `${r.name}: ${JSON.stringify(r.result).slice(0, 4000)}`)
            .join("\n")}\n\n結果を踏まえて日本語で簡潔に説明してください。操作を用意した場合は「承認して実行」を押すまでファイルは変わらないと伝えてください。`,
        });
      }
      continue;
    }
    await queueFallbackMove();
    await queueFallbackTrash();
    return {
      text:
        fallbackKind === "trash"
          ? approvalNote(`空のサブフォルダを${actions.length}件、ゴミ箱へ移動する操作を用意しました。中身のあるフォルダは変更していません。`, actions)
          : fallbackQueued
            ? approvalNote("", actions)
            : approvalNote(parsed.text, actions),
      trace,
      files: [...files],
      actions,
      usage: res.usage,
    };
  }
  await queueFallbackMove();
  await queueFallbackTrash();
  return {
    text: actions.length
      ? `操作を${actions.length}件用意しました。内容を確認して「承認して実行」を押してください。`
      : "情報を集めましたが回答をまとめられませんでした。もう一度質問してください。",
    trace,
    files: [...files],
    actions,
  };
}

function safeParse(s) {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return s;
  }
}

function summarizeForTrace(result) {
  if (result?.error) return result.error;
  if (result?.rejected?.length && !result?.queued) return result.rejected[0].error;
  if (result?.entries) return `${result.entries.length}件`;
  if (result?.files) return `${result.files.length}件`;
  if (result?.byKind) return `合計 ${result.total}件`;
  return "ok";
}

const ORGANIZE_SCHEMA_HINT = `返すJSON（1行・インデント無し・コードブロック無し・前置き無し）:
{"summary":"2〜3文","groups":[{"name":"01_画像","description":"画像素材","count":0}],"operations":[{"type":"move","source":"<一覧のname>","destination":"<フォルダ名>\\\\<ファイル名>","reason":"20文字以内","confidence":0.9}],"unclassified":["<一覧のname>"]}`;

const ORGANIZE_RULES = `ルール:
- 一覧に無いファイル名を作らない。source は一覧の name をそのまま使う。
- destination はこのフォルダからの相対パス（例 01_画像\\name.ext）。フォルダは直下に作る。
- 分類が曖昧なものは operations に入れず unclassified に入れる。無理に分類しない。
- create_folder は書かない（アプリが destination から自動作成する）。分類できたファイルは必ず move する。
- delete / trash は提案しない。
- 画像は撮影・素材・スクリーンショット等、ファイル名から判断できる範囲で分ける。
- 1ファイル1 operation。reason は短く、confidence は 0〜1。
- 日本語のフォルダ名でよいが、先頭に番号を付ける（例 01_画像）。`;

const DEFAULT_CONTEXT_TOKENS = 8192;
const EST_CHARS_PER_TOKEN = 2.6;
/** Slow local NPUs measured ~8.8 tok/s, so token budgets must drive the timeout. */
const LOCAL_MS_PER_TOKEN = 320;
const REMOTE_MS_PER_TOKEN = 120;
const MAX_PROPOSAL_TOKENS = 8192;

const estimateTokens = (text) => Math.ceil(String(text || "").length / EST_CHARS_PER_TOKEN);

function organizeListing(files) {
  return files
    .map((e) => `${e.name}\t${fmtSize(e.size)}\t${new Date(e.mtime || Date.now()).toISOString().slice(0, 10)}\t${e.kind || "other"}`)
    .join("\n");
}

/**
 * Split the file list so that prompt + completion both fit the model context.
 * A 2048-token NPU model can only plan ~9 files per call; a 131k-context model
 * takes all of them at once.
 */
function chunkForContext(files, ctxTokens, maxPerChunk = 120) {
  const usable = Math.max(1024, ctxTokens - 256);
  const perFile = 115;
  const reserve = 820;
  const size = Math.max(3, Math.min(maxPerChunk, Math.floor((usable - reserve) / perFile)));
  const chunks = [];
  for (let i = 0; i < files.length; i += size) chunks.push(files.slice(i, i + size));
  return chunks;
}

function organizePrompt({ root, instruction, files, total, offset }) {
  return `フォルダ: ${root}
ユーザーの指示: ${instruction || "このフォルダを用途・プロジェクト・種類ごとに整理して。用途やプロジェクトが分かるようにフォルダ分けする。"}
${total > files.length ? `対象: ${total}件のうち ${offset + 1}〜${offset + files.length}件目\n` : ""}
ファイル一覧（name / size / modified / kind）:
${organizeListing(files)}

${ORGANIZE_RULES}
${ORGANIZE_SCHEMA_HINT}`;
}

function resolveSource(raw, byPath, byName) {
  const value = String(raw || "").trim().replace(/^["']|["']$/g, "");
  if (!value) return null;
  const direct = byPath.get(normalizePath(value).toLowerCase());
  if (direct) return direct;
  const base = value.split(/[\\/]+/).filter(Boolean).pop()?.toLowerCase();
  return (base && byName.get(base)) || null;
}

/** Accepts absolute paths, root-relative paths, and paths that repeat the root folder name. */
function resolveDestination(raw, root) {
  const normRoot = normalizePath(root);
  const value = String(raw || "").trim().replace(/^["']|["']$/g, "").replace(/\//g, "\\");
  if (!value) return "";
  if (/^[a-zA-Z]:\\/.test(value) || value.startsWith("\\\\")) {
    if (isInside(value, normRoot)) return normalizePath(value);
    const idx = value.toLowerCase().indexOf(normRoot.toLowerCase());
    if (idx < 0) return "";
    return normalizePath(value.slice(idx));
  }
  const parts = value.split("\\").filter(Boolean);
  if (parts[0]?.toLowerCase() === path.basename(normRoot).toLowerCase()) parts.shift();
  if (!parts.length || parts.some((p) => p === "..")) return "";
  return normalizePath(path.join(normRoot, ...parts));
}

function uniqueDestination(dest, used) {
  const key = dest.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return dest;
  }
  const ext = path.extname(dest);
  const base = ext ? dest.slice(0, -ext.length) : dest;
  let n = 2;
  let candidate = `${base} (${n})${ext}`;
  while (used.has(candidate.toLowerCase())) {
    n++;
    candidate = `${base} (${n})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function mergeGroups(groups) {
  const map = new Map();
  for (const g of groups) {
    const name = String(g?.name || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const prev = map.get(key);
    if (prev) prev.count = (Number(prev.count) || 0) + (Number(g.count) || 0);
    else map.set(key, { ...g, name, description: String(g.description || ""), count: Number(g.count) || 0 });
  }
  return [...map.values()];
}

function proposalFailure(err, { files, budget, attempts, truncated, timeoutMs }) {
  if (err.code === "TIMEOUT") {
    return new ProviderError(
      `${err.message}。このモデルは遅いため（目安 ${Math.round(timeoutMs / 1000)}秒）、対象を絞るか速いモデルを選んでください。`,
      { code: err.code },
    );
  }
  if (err.code === "BAD_JSON" || err.code === "EMPTY_RESPONSE") {
    const why = truncated ? "出力上限でJSONが途中で切れました" : "JSONを解釈できませんでした";
    return new ProviderError(
      `${why}（${files}件 / 上限${budget}トークン / 試行${attempts}回）。対象を絞るか、より大きい出力上限のモデルを選んでください。`,
      { code: err.code },
    );
  }
  return err;
}

export async function proposeOrganization({ provider, root, entries, instruction, maxFiles = 120 }) {
  const list = Array.isArray(entries) ? entries : entries?.entries || [];
  const files = list.filter((e) => !e.isDir).slice(0, maxFiles);
  if (!files.length) throw new ProviderError("整理できるファイルがありません", { code: "EMPTY" });

  const started = Date.now();
  const ctxTokens = Number(await provider.contextWindow?.()) || DEFAULT_CONTEXT_TOKENS;
  const chunks = chunkForContext(files, ctxTokens);
  const byPath = new Map(files.map((f) => [normalizePath(f.path).toLowerCase(), f]));
  const nameCount = new Map();
  for (const f of files) {
    const key = String(f.name || path.basename(f.path)).toLowerCase();
    nameCount.set(key, (nameCount.get(key) || 0) + 1);
  }
  const byName = new Map();
  for (const f of files) {
    const key = String(f.name || path.basename(f.path)).toLowerCase();
    if (nameCount.get(key) === 1) byName.set(key, f);
  }

  const summaries = [];
  const groupParts = [];
  const valid = [];
  const rejected = [];
  const unclassified = [];
  const chunkMeta = [];

  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index];
    const offset = index * chunk[0].length;
    const prompt = organizePrompt({ root, instruction, files: chunk, total: files.length, offset });
    const promptTokens = estimateTokens(SYSTEM_PROMPT) + estimateTokens(prompt);
    const maxOutput = Math.max(600, Math.min(MAX_PROPOSAL_TOKENS, ctxTokens - promptTokens - 96));
    let budget = Math.max(700, Math.min(maxOutput, chunk.length * 110 + 400));
    const timeoutMs = Math.min(
      1_900_000,
      Math.max(180_000, Math.round(budget * (provider.isLocal ? LOCAL_MS_PER_TOKEN : REMOTE_MS_PER_TOKEN))),
    );

    let res;
    let parsed;
    let attempts = 0;
    while (true) {
      attempts++;
      try {
        res = await provider.chat({
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: prompt },
          ],
          json: provider.capabilities.json,
          temperature: 0.1,
          maxTokens: budget,
          timeoutMs,
        });
        parsed = extractJson(res.content);
        break;
      } catch (err) {
        // Reasoning models can spend the whole budget thinking and stop mid-JSON.
        // Escalate the ceiling instead of asking the user to re-run a 10-minute call.
        const truncated = res?.finishReason === "length";
        if (truncated && attempts < 3 && budget < maxOutput) {
          budget = Math.min(maxOutput, Math.round(budget * 1.7));
          res = undefined;
          continue;
        }
        throw proposalFailure(err, {
          files: chunk.length,
          budget,
          attempts,
          truncated,
          timeoutMs,
        });
      }
    }

    summaries.push(parsed.summary || "");
    groupParts.push(...(Array.isArray(parsed.groups) ? parsed.groups : []));
    chunkMeta.push({
      files: chunk.length,
      tokens: res.usage?.completion_tokens ?? null,
      seconds: Math.round((res.usage?.completion_time_ms ?? 0) / 100) / 10,
      attempts,
      finishReason: res.finishReason,
    });

    const seen = new Map(chunk.map((f) => [normalizePath(f.path).toLowerCase(), f]));
    const rawOps = Array.isArray(parsed.operations) ? parsed.operations : [];
    for (const op of rawOps) {
      const type = String(op.type || "").toLowerCase();
      if (type === "delete" || type === "trash") {
        rejected.push({ reason: "削除は提案できません", op });
        continue;
      }
      if (type === "create_folder") {
        const dest = resolveDestination(op.destination, root);
        if (!dest) rejected.push({ reason: "フォルダ外への移動", op });
        else valid.push({ ...op, type: "create_folder", destination: dest });
        continue;
      }
      if (type !== "move" && type !== "copy" && type !== "rename") continue;
      const entry = resolveSource(op.source, seen, byName);
      if (!entry) {
        rejected.push({ reason: "一覧に存在しないパス", op });
        continue;
      }
      const dest = resolveDestination(op.destination, root);
      if (!dest || !isInside(dest, root)) {
        rejected.push({ reason: "フォルダ外への移動", op });
        continue;
      }
      valid.push({
        ...op,
        type,
        source: entry.path,
        destination: dest,
        reason: String(op.reason || "").slice(0, 80),
        confidence: typeof op.confidence === "number" ? op.confidence : 0.8,
      });
    }

    for (const raw of Array.isArray(parsed.unclassified) ? parsed.unclassified : []) {
      const entry = resolveSource(raw, seen, byName);
      if (entry && !unclassified.includes(entry.path)) unclassified.push(entry.path);
      else if (!entry && typeof raw === "string" && raw.trim()) unclassified.push(raw.trim());
    }
  }

  // Turn the model's moves into an executable plan: folders are created here so the
  // model never has to spend tokens on create_folder operations.
  const ops = [];
  const created = new Set();
  const usedDest = new Set();
  for (const op of valid) {
    if (op.type === "create_folder") {
      if (op.destination.toLowerCase() === normalizePath(root).toLowerCase()) continue;
      if (!created.has(op.destination.toLowerCase())) {
        created.add(op.destination.toLowerCase());
        ops.push(op);
      }
      continue;
    }
    const destination = uniqueDestination(op.destination, usedDest);
    const dir = path.dirname(destination);
    if (dir.toLowerCase() !== normalizePath(root).toLowerCase() && !created.has(dir.toLowerCase())) {
      created.add(dir.toLowerCase());
      ops.push({ type: "create_folder", destination: dir, reason: "整理先フォルダ", confidence: 1 });
    }
    ops.push({ ...op, destination });
  }

  const groups = mergeGroups(groupParts);
  const summary = summaries.filter(Boolean).join(" ") ||
    (ops.length ? "整理案を作成しました。" : "分類できるファイルが見つかりませんでした。");

  return {
    root,
    summary: chunks.length > 1 ? `${summary}（${files.length}件を${chunks.length}回に分けて生成）` : summary,
    analysis: null,
    groups,
    operations: ops,
    unclassified,
    rejected,
    files: files.map((f) => ({ path: f.path, name: f.name, kind: f.kind, size: f.size })),
    model: provider.config.model,
    provider: provider.label,
    local: provider.isLocal,
    chunks: chunkMeta,
    contextTokens: ctxTokens,
    elapsedMs: Date.now() - started,
    createdAt: Date.now(),
  };
}

const IMAGE_ANALYSIS_PROMPT = `この画像をファイル管理のために分析してください。JSONのみで返す:
{
  "summary": "何が写っているか1〜2文（日本語）",
  "category": "screenshot|photo|render|illustration|texture|document|icon|other",
  "tags": ["短いタグ", "short tag"],
  "text": "画像内に読める文字があれば抜き出す（無ければ空文字）",
  tagsのルール: 日本語か英語の短い名詞を3〜6個（1〜3語、16文字以内）。#・記号・絵文字・URL・ファイル名・説明文・「日本語タグ」のような仮の文字列は入れない
  "confidence": 0.0
}`;

function fileToDataUrl(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mime = mimeOf(filePath);
  if (!mime.startsWith("image/")) return null;
  if (["psd", "ai", "clip", "exr", "hdr", "dng", "cr2", "nef", "arw", "raf"].includes(ext)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 12 * 1024 * 1024) return null; // keep payloads sane
    return `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
  } catch {
    return null;
  }
}

export async function analyzeFiles({ provider, files, onProgress, signal }) {
  const caps = provider.capabilities;
  const results = [];
  for (let i = 0; i < files.length; i++) {
    if (signal?.aborted) break;
    const file = files[i];
    const kind = kindOf(file.path, false);
    onProgress?.({ index: i, total: files.length, file: file.path, provider: provider.label, model: provider.config.model });
    try {
      let messages;
      let transcriptOut = "";
      const canVision = caps.vision && kind === "image";
      const dataUrl = canVision ? file.dataUrl || fileToDataUrl(file.path) : null;
      if (kind === "image" && dataUrl) {
        messages = [
          { role: "system", content: "画像を分析してJSONだけを返すアシスタントです。" },
          {
            role: "user",
            content: [{ type: "text", text: IMAGE_ANALYSIS_PROMPT }, imagePart(dataUrl)],
          },
        ];
      } else if (kind === "video" && file.frames?.length) {
        messages = [
          { role: "system", content: "動画フレームを分析してJSONだけを返すアシスタントです。" },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `この動画の代表フレームです。内容・タグをJSONで返してください:
{"summary":"内容","tags":["短いタグ"],"category":"edit|footage|tutorial|other","confidence":0.0}
tagsは日本語か英語の短い名詞を3〜6個（1〜3語、16文字以内）。#・記号・絵文字・URL・ファイル名・説明文は入れない。
ファイル名: ${file.name}`,
              },
              ...file.frames.slice(0, 3).map((d) => imagePart(d)),
            ],
          },
        ];
      } else {
        if (kind === "audio" && caps.audio && provider.config.audioModel) {
          try {
            const res = await provider.transcribe(file.path);
            transcriptOut = res.text || "";
          } catch {
            // Transcription is optional: fall back to metadata-only inference.
            transcriptOut = "";
          }
        }
        // Text-only models get measured image facts (size / palette / quadrants)
        // instead of the raw picture, so the description is grounded in the file.
        const facts = kind === "image" ? file.imageFacts || (await imageFacts(file.path)) : null;
        const factLine = facts
          ? `\n画像の実測値: ${facts.width}×${facts.height}px（縦横比 ${facts.aspect}）/ 平均色 ${facts.avgColor} / 明るさ ${facts.brightness} / 四隅TL ${facts.quadrants.topLeft} TR ${facts.quadrants.topRight} BL ${facts.quadrants.bottomLeft} BR ${facts.quadrants.bottomRight}`
          : "";
        const meta = `名前: ${file.name}\n種類: ${kind}\nサイズ: ${fmtSize(file.size)}\n更新: ${new Date(file.mtime || Date.now()).toISOString().slice(0, 10)}${factLine}${transcriptOut ? `\n文字起こし:\n${transcriptOut.slice(0, 4000)}` : "\n（音声の中身は未取得。メタデータのみ）"}`;
        messages = [
          {
            role: "system",
            content:
              "ファイル名とメタデータから内容を推定するアシスタントです。推測であることを踏まえた表現にしてください。画像の実測値（寸法・平均色・明るさ・四隅の色）は本物の計測値なので、構図や明るさの傾向はそれを根拠に述べてよいが、被写体そのものは見えていないことを前提にしてください。",
          },
          {
            role: "user",
            content: `${meta}\n\nこのファイルの内容を推定し、JSONのみで返してください:
{"summary":"推定内容（日本語）","category":"分類","tags":["短いタグ"],"confidence":0.0（推測の確からしさ）}
tagsは日本語か英語の短い名詞を3〜6個（1〜3語、16文字以内）。#・記号・絵文字・URL・ファイル名・説明文は入れない。`,
          },
        ];
      }
      const res = await provider.chat({ messages, json: true, temperature: 0.1, maxTokens: 500, timeoutMs: 90_000 });
      const parsed = extractJson(res.content);
      results.push({
        path: file.path,
        ok: true,
        summary: parsed.summary || "",
        category: parsed.category || null,
        tags: cleanAiTags(parsed.tags),
        text: parsed.text || "",
        transcript: transcriptOut || undefined,
        confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.5,
        multimodal: Boolean(dataUrl || file.frames?.length),
        model: res.model,
        provider: provider.label,
      });
    } catch (err) {
      results.push({ path: file.path, ok: false, error: err.message });
    }
  }
  return results;
}

const SEARCH_PROMPT = `ユーザーの自然言語の検索意図を、ローカルインデックスの検索条件JSONに変換してください。
JSONのみを返す:
{
  "text": "ファイル名/パス/タグに含まれる可能性がある語（無ければ空文字）",
  "kinds": ["image","video","audio","model3d","document","code","archive","other" のうち該当],
  "tags": ["タグ"],
  "minSize": バイト数（不明なら省略）,
  "modifiedAfterDays": 何日前以降か（不明なら省略）,
  "orderBy": "mtime|size|name",
  "interpretation": "検索意図の短い説明（日本語）"
}`;

export async function naturalLanguageSearch({ provider, query }) {
  const res = await provider.chat({
    messages: [
      { role: "system", content: SEARCH_PROMPT },
      { role: "user", content: query },
    ],
    json: true,
    temperature: 0,
    maxTokens: 400,
  });
  const parsed = extractJson(res.content);
  const kindMap = {
    image: "image", images: "image", 画像: "image",
    video: "video", videos: "video", 動画: "video",
    audio: "audio", 音声: "audio",
    "3d": "model3d", model3d: "model3d", model: "model3d",
    document: "document", pdf: "document", 文書: "document",
    code: "code", コード: "code",
  };
  return {
    interpretation: parsed.interpretation || query,
    query: {
      text: parsed.text || "",
      kinds: Array.isArray(parsed.kinds) ? [...new Set(parsed.kinds.map((k) => kindMap[String(k).toLowerCase()] || k))] : [],
      tags: parsed.tags || [],
      minSize: typeof parsed.minSize === "number" ? parsed.minSize : undefined,
      modifiedAfter: parsed.modifiedAfterDays ? Date.now() - parsed.modifiedAfterDays * 86400_000 : undefined,
      orderBy: parsed.orderBy,
    },
    model: res.model,
    provider: provider.label,
  };
}

export { assertAllowed, capabilitiesFor, fmtSize };
