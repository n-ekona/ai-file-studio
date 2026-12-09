// Instrumented probe for slow 8B models: shows exactly where an organize proposal
// stops (reasoning tokens vs context limit vs JSON cut) instead of only "BAD_JSON".
//
//   AFS_MODEL=DeepSeek-R1-Distill-Llama-8B-NPU npx electron scripts/probe-8b.mjs
import { app } from "electron";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { OpenAICompatibleProvider, capabilitiesFor, normalizeEndpoint, extractJson } from "../electron/services/ai/providers.mjs";
import { proposeOrganization } from "../electron/services/ai/agent.mjs";
import { listFolder } from "../electron/services/fs-service.mjs";

const ENDPOINT = process.env.AFS_LEMONADE || "http://127.0.0.1:13305/api/v1";
const MODEL = process.env.AFS_MODEL || "DeepSeek-R1-Distill-Llama-8B-NPU";
const MAX_FILES = Number(process.env.AFS_FILES || 20);

function pickFolder() {
  const candidates = [
    path.join(os.homedir(), "Pictures", "ENDFIELD"),
    path.join(os.homedir(), "Pictures"),
    path.join(os.homedir(), "Downloads"),
  ];
  for (const c of candidates) {
    try {
      if (fs.readdirSync(c).length) return c;
    } catch {
      /* next */
    }
  }
  return os.homedir();
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

app.whenReady().then(async () => {
  const config = {
    id: "lemonade",
    name: "Lemonade (Local)",
    endpoint: normalizeEndpoint(ENDPOINT),
    model: MODEL,
    local: true,
    requiresKey: false,
    temperature: 0.1,
    maxTokens: 1800,
    capabilities: capabilitiesFor(MODEL),
  };
  const provider = new OpenAICompatibleProvider(config, "");
  log("model:", MODEL, "endpoint:", config.endpoint);

  const root = pickFolder();
  const listing = await listFolder(root, { limit: MAX_FILES, sort: "name", order: "asc" });
  const entries = listing.entries.filter((e) => !e.isDir);
  log("folder:", root, "entries:", entries.length);

  // 1. Raw chat with the real organize prompt, so finish_reason/usage are visible.
  const listingText = entries
    .map((e) => `${e.name}\t${e.size}\t${new Date(e.mtime).toISOString().slice(0, 10)}\t${e.kind}`)
    .join("\n");
  const prompt = `フォルダ: ${root}\nユーザーの指示: 画像・動画・その他に分けて、番号付きフォルダに整理する案を作ってください。\n\nファイル一覧（name / size / modified / kind）:\n${listingText}\n\nJSONのみで返してください: {"summary":"...","operations":[{"type":"move","source":"...","destination":"...","reason":"...","confidence":0.9}],"unclassified":[]}`;
  log("prompt chars:", prompt.length, "approx tokens:", Math.round(prompt.length / 3));

  for (const budget of process.env.AFS_RAW === "0" ? [] : [1200, 3000]) {
    const t = Date.now();
    log(`raw chat max_tokens=${budget} ... (start)`);
    try {
      const res = await provider.chat({
        messages: [
          { role: "system", content: "ファイル整理の提案をJSONのみで返すアシスタントです。" },
          { role: "user", content: prompt },
        ],
        json: true,
        temperature: 0.1,
        maxTokens: budget,
        timeoutMs: 1_800_000,
      });
      const secs = ((Date.now() - t) / 1000).toFixed(1);
      let parsed = null;
      let parseError = "";
      try {
        parsed = extractJson(res.content);
      } catch (err) {
        parseError = err.message;
      }
      log(
        `raw chat max_tokens=${budget} done in ${secs}s`,
        "finish_reason:", res.finishReason,
        "usage:", JSON.stringify(res.usage),
        "content chars:", res.content.length,
        "json:", parsed ? `ok ops=${(parsed.operations || []).length}` : `FAIL ${parseError}`,
      );
      log("content head:", JSON.stringify(res.content.slice(0, 240)));
      log("content tail:", JSON.stringify(res.content.slice(-240)));
    } catch (err) {
      log(`raw chat max_tokens=${budget} ERROR after ${((Date.now() - t) / 1000).toFixed(1)}s:`, err.code, err.message);
    }
  }

  // 2. The real code path.
  const t2 = Date.now();
  log("proposeOrganization start");
  try {
    const proposal = await proposeOrganization({
      provider,
      root,
      entries,
      instruction: "画像・動画・その他に分けて、番号付きフォルダに整理する案を作ってください。",
    });
    log(
      `proposeOrganization done in ${((Date.now() - t2) / 1000).toFixed(1)}s`,
      "ops:", proposal.operations.length,
      "unclassified:", proposal.unclassified.length,
      "rejected:", proposal.rejected.length,
    );
    for (const op of proposal.operations.slice(0, 8)) {
      log(`  ${op.type}: ${path.basename(op.source || "")} -> ${path.basename(op.destination || "")}`);
    }
  } catch (err) {
    log(`proposeOrganization FAILED after ${((Date.now() - t2) / 1000).toFixed(1)}s:`, err.code, err.message);
  }
  app.exit(0);
});
