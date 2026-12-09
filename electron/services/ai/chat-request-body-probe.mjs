// 一時検証用スクリプト（不要になったら削除してよい）
//
// 目的:
//   OpenAI互換プロバイダの chat リクエストで、config に model / temperature /
//   maxTokens が無い(null/undefined/空文字)ときに、実際に fetch へ渡る
//   JSON body へ null が混入するかを確認する。
//   さらに、ツール呼び出しがあるケースで assistant メッセージの tool_calls に
//   null が入らないかも runChat 経由で確認する。
//
// 実行: node electron/services/ai/chat-request-body-probe.mjs
// 出力: <OS temp>/aifs-chat-body-probe/report.json と標準出力のサマリ

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenAICompatibleProvider } from "./providers.mjs";
import { runChat } from "./agent.mjs";

const outDir = path.join(os.tmpdir(), "aifs-chat-body-probe");
fs.mkdirSync(outDir, { recursive: true });
const reportPath = path.join(outDir, "report.json");

const report = {
  generatedAt: new Date().toISOString(),
  bodyCases: [],
  toolCallCases: [],
  findings: [],
};

// ---------------------------------------------------------------- fetch 差し替え
// provider.chat が本当に作る body を捕まえるため、fetch をスタブする。
let lastBody = null;
let lastUrl = null;
globalThis.fetch = async (url, init) => {
  lastUrl = String(url);
  lastBody = init?.body ?? null;
  const payload = {
    id: "chatcmpl-probe",
    model: "probe-model",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const probeDirs = ["C:/probe", "C:/probe/sub"];

// ---------------------------------------------------------------- body ケース
const configCases = [
  { id: "model=undefined, temperature=undefined, maxTokens=undefined", config: { model: undefined, temperature: undefined, maxTokens: undefined } },
  { id: "model=null, temperature=null, maxTokens=null", config: { model: null, temperature: null, maxTokens: null } },
  { id: "model='', temperature未設定, maxTokens未設定", config: { model: "" } },
  { id: "model='test-model', temperature未設定, maxTokens未設定", config: { model: "test-model" } },
  { id: "model='test-model', temperature=0.3, maxTokens=1024", config: { model: "test-model", temperature: 0.3, maxTokens: 1024 } },
  { id: "model=undefined + chat側でtemperature/maxTokens指定", config: { model: undefined }, chat: { temperature: 0.1, maxTokens: 500 } },
  { id: "model='test-model' + json=true", config: { model: "test-model" }, chat: { json: true } },
];

const messages = [{ role: "user", content: "こんにちは" }];

for (const c of configCases) {
  const provider = new OpenAICompatibleProvider(
    {
      id: "probe",
      name: "probe",
      endpoint: "http://127.0.0.1:1234",
      local: true,
      requiresKey: false,
      ...c.config,
    },
    "dummy-key",
  );

  lastBody = null;
  let error = null;
  try {
    await provider.chat({ messages, ...(c.chat || {}) });
  } catch (err) {
    error = err?.message || String(err);
  }

  let parsed = null;
  let parseError = null;
  try {
    parsed = lastBody ? JSON.parse(lastBody) : null;
  } catch (err) {
    parseError = err?.message || String(err);
  }

  const entry = {
    id: c.id,
    requestUrl: lastUrl,
    error,
    parseError,
    rawBody: lastBody,
    body: parsed,
    model: parsed ? { value: parsed.model, type: typeof parsed.model, isNull: parsed.model === null } : null,
    temperature: parsed
      ? { value: parsed.temperature, type: typeof parsed.temperature, isNull: parsed.temperature === null }
      : null,
    maxTokens: parsed
      ? { value: parsed.max_tokens, type: typeof parsed.max_tokens, isNull: parsed.max_tokens === null }
      : null,
    hasTools: parsed ? Object.prototype.hasOwnProperty.call(parsed, "tools") : null,
    toolChoice: parsed ? parsed.tool_choice ?? null : null,
    responseFormat: parsed ? parsed.response_format ?? null : null,
  };
  report.bodyCases.push(entry);

  if (entry.model?.isNull) report.findings.push(`${c.id}: body の model が JSON null`);
  if (entry.temperature?.isNull) report.findings.push(`${c.id}: body の temperature が JSON null`);
  if (entry.maxTokens?.isNull) report.findings.push(`${c.id}: body の max_tokens が JSON null`);
  if (lastBody && lastBody.includes('"model":"null"')) report.findings.push(`${c.id}: body に文字列 "null" が混入`);
}

// ---------------------------------------------------------------- ツール呼び出し
const toolSchemas = [
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "フォルダ直下を一覧する",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  },
];

function makeFakeTools() {
  return {
    schemas: toolSchemas,
    async run(name) {
      return { path: probeDirs[0], total: 1, entries: [{ name: "a.txt", path: "C:/probe/a.txt" }], tool: name };
    },
    extractFiles(result) {
      return (result?.entries || []).map((e) => e.path);
    },
  };
}

// 1回目の応答だけ差し替え、2回目以降は通常応答を返す fake provider。
function makeFakeProvider({ firstResponse, config }) {
  const calls = [];
  return {
    config,
    capabilities: { text: true, tools: true, json: true, vision: false, audio: false, embedding: false },
    label: "fake",
    isLocal: true,
    calls,
    async chat(args) {
      calls.push({
        messages: JSON.parse(JSON.stringify(args.messages)),
        tools: args.tools ? args.tools.length : 0,
        temperature: args.temperature,
        maxTokens: args.maxTokens,
        jsonBody: JSON.stringify({
          model: config.model,
          messages: args.messages,
          stream: false,
          temperature: args.temperature ?? config.temperature ?? 0.2,
          max_tokens: args.maxTokens ?? config.maxTokens ?? 2048,
          ...(args.tools?.length ? { tools: args.tools, tool_choice: "auto" } : {}),
        }),
      });
      const res = calls.length === 1 ? firstResponse : {
        content: "完了しました",
        reasoning: "",
        toolCalls: [],
        finishReason: "stop",
        usage: null,
        model: config.model,
      };
      return res;
    },
    async contextWindow() {
      return 8192;
    },
  };
}

const toolCases = [
  {
    id: "tool_calls 正常 (id/name/arguments すべて文字列)",
    firstResponse: {
      content: "",
      reasoning: "",
      toolCalls: [
        { id: "call_1", type: "function", function: { name: "list_directory", arguments: '{"path":"C:/probe"}' } },
      ],
      finishReason: "tool_calls",
      usage: null,
      model: "test-model",
    },
  },
  {
    id: "tool_calls で id が欠落 (undefined)",
    firstResponse: {
      content: "",
      reasoning: "",
      toolCalls: [{ type: "function", function: { name: "list_directory", arguments: '{"path":"C:/probe"}' } }],
      finishReason: "tool_calls",
      usage: null,
      model: "test-model",
    },
  },
  {
    id: "tool_calls で arguments がオブジェクト (文字列でない)",
    firstResponse: {
      content: "",
      reasoning: "",
      toolCalls: [{ id: "call_2", type: "function", function: { name: "list_directory", arguments: { path: "C:/probe" } } }],
      finishReason: "tool_calls",
      usage: null,
      model: "test-model",
    },
  },
  {
    id: "tool_calls で arguments が null",
    firstResponse: {
      content: "",
      reasoning: "",
      toolCalls: [{ id: "call_3", type: "function", function: { name: "list_directory", arguments: null } }],
      finishReason: "tool_calls",
      usage: null,
      model: "test-model",
    },
  },
  {
    id: "toolCalls 空 + content がツール呼び出しJSONテキスト (implicitToolCall)",
    firstResponse: {
      content: '{"name":"list_directory","arguments":{"path":"C:/probe"}}',
      reasoning: "",
      toolCalls: [],
      finishReason: "stop",
      usage: null,
      model: "test-model",
    },
  },
];

for (const tc of toolCases) {
  const config = { model: "test-model", temperature: undefined, maxTokens: undefined };
  const provider = makeFakeProvider({ firstResponse: tc.firstResponse, config });
  const tools = makeFakeTools();

  let error = null;
  try {
    await runChat({ provider, messages: [{ role: "user", content: "一覧して" }], tools, context: null });
  } catch (err) {
    error = err?.message || String(err);
  }

  // 2回目呼び出しのメッセージ（= tool_calls を含む会話）を取り出す。
  const followUp = provider.calls[1] || null;
  const assistantMsg = followUp?.messages?.find((m) => m.role === "assistant") || null;
  const serializedAssistant = assistantMsg ? JSON.stringify(assistantMsg) : null;

  const entry = {
    id: tc.id,
    error,
    chatCalls: provider.calls.length,
    firstRequestBody: provider.calls[0] ? JSON.parse(provider.calls[0].jsonBody) : null,
    assistantMessage: assistantMsg,
    serializedAssistant,
    hasStringNull: serializedAssistant ? serializedAssistant.includes(':"null"') : null,
    hasJsonNull: serializedAssistant ? /:null[,}]/.test(serializedAssistant) : null,
    rawContentIsNull: serializedAssistant ? serializedAssistant.includes('"content":null') : null,
  };
  // 生の null がどのキーかも拾う
  if (assistantMsg) {
    entry.nullKeys = Object.entries(assistantMsg)
      .filter(([, v]) => v === null)
      .map(([k]) => k);
    entry.toolCallNullKeys = Array.isArray(assistantMsg.tool_calls)
      ? assistantMsg.tool_calls.flatMap((call, i) =>
          Object.entries(call || {})
            .filter(([, v]) => v === null || v === undefined)
            .map(([k, v]) => `tool_calls[${i}].${k}=${String(v)}`),
        )
      : [];
  }
  report.toolCallCases.push(entry);

  if (entry.hasStringNull) report.findings.push(`${tc.id}: assistant メッセージに文字列 "null" が混入`);
  if (entry.rawContentIsNull) report.findings.push(`${tc.id}: assistant の content が JSON null`);
  if (entry.toolCallNullKeys?.length) report.findings.push(`${tc.id}: ${entry.toolCallNullKeys.join(", ")}`);
}

fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");

// ---------------------------------------------------------------- 標準出力サマリ
console.log("=== body ケース ===");
for (const c of report.bodyCases) {
  console.log(`\n[${c.id}]`);
  if (c.error) console.log(`  error: ${c.error}`);
  console.log(`  raw: ${c.rawBody}`);
  if (c.model) console.log(`  model: ${JSON.stringify(c.model)}`);
  if (c.temperature) console.log(`  temperature: ${JSON.stringify(c.temperature)}`);
  if (c.maxTokens) console.log(`  max_tokens: ${JSON.stringify(c.maxTokens)}`);
}

console.log("\n=== ツール呼び出しケース ===");
for (const c of report.toolCallCases) {
  console.log(`\n[${c.id}]`);
  if (c.error) console.log(`  error: ${c.error}`);
  console.log(`  chat 呼び出し回数: ${c.chatCalls}`);
  console.log(`  assistant メッセージ: ${c.serializedAssistant ?? "(生成されず)"}`);
  if (c.nullKeys?.length) console.log(`  null のキー: ${c.nullKeys.join(", ")}`);
  if (c.toolCallNullKeys?.length) console.log(`  tool_calls 側: ${c.toolCallNullKeys.join(", ")}`);
}

console.log("\n=== 判定 ===");
if (!report.findings.length) console.log("null の混入は検出されませんでした。");
else for (const f of report.findings) console.log(`- ${f}`);

console.log(`\nレポート: ${reportPath}`);
process.exit(0);
