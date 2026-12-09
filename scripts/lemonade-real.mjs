// Live Lemonade check. Runs under Electron so local image measurement works too:
//
//   npx electron scripts/lemonade-real.mjs
//
// Verifies: model list, connection test with real inference, AI organization
// proposal on a folder of real files, image analysis, and natural-language search.
import { app } from "electron";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import {
  OpenAICompatibleProvider, capabilitiesFor, normalizeEndpoint,
} from "../electron/services/ai/providers.mjs";
import { analyzeFiles, naturalLanguageSearch, proposeOrganization } from "../electron/services/ai/agent.mjs";
import { listFolder } from "../electron/services/fs-service.mjs";
import { imageFacts } from "../electron/services/ai/local-vision.mjs";

const ENDPOINT = process.env.AFS_LEMONADE || "http://127.0.0.1:13305/api/v1";
const MODEL = process.env.AFS_MODEL || "Qwen2.5-Coder-1.5B-Instruct-NPU";

const results = [];
let failures = 0;
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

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

app.whenReady().then(async () => {
  const started = Date.now();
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
  console.log("endpoint:", config.endpoint, "model:", config.model);
  const provider = new OpenAICompatibleProvider(config, "");

  try {
    // 1. model list ---------------------------------------------------------
    const models = await provider.listModels();
    check("model list", models.length > 0, `${models.length} models: ${models.join(", ")}`);
    check("configured model is installed", models.includes(MODEL));

    // 2. connection test (list + real completion, includes Lemonade auto-load) --
    const t0 = Date.now();
    const test = await provider.test();
    check("connection test", test.ok === true, `${Date.now() - t0}ms`);
    check("real inference", test.inference?.ok === true, `${test.inference?.latencyMs}ms "${(test.inference?.text || "").replace(/\s+/g, " ").slice(0, 40)}" ${test.inference?.error || ""}`);

    // 3. organization proposal on real files --------------------------------
    const root = pickFolder();
    const listing = await listFolder(root, { limit: 12, sort: "name", order: "asc" });
    const entries = listing.entries.filter((e) => !e.isDir);
    console.log(`\nproposal folder: ${root} (${entries.length} files of ${listing.total})`);
    const t1 = Date.now();
    const proposal = await proposeOrganization({
      provider,
      root,
      entries,
      instruction: "画像・動画・その他に分けて、番号付きフォルダに整理する案を作ってください。",
    });
    const secs = ((Date.now() - t1) / 1000).toFixed(1);
    check("proposal returns operations", proposal.operations.length > 0, `${proposal.operations.length} ops / ${proposal.unclassified.length} unclassified in ${secs}s`);
    check("proposal paths stay inside root", proposal.operations.every((op) => {
      const target = op.destination || op.source || "";
      return !target || target.toLowerCase().startsWith(root.toLowerCase());
    }));
    check("proposal rejects invented paths", proposal.rejected.every((r) => r.reason === "一覧に存在しないパス" || r.reason === "フォルダ外への移動"));
    console.log("  summary:", proposal.summary.slice(0, 160).replace(/\s+/g, " "));
    for (const op of proposal.operations.slice(0, 6)) {
      console.log(`  op ${op.type}: ${path.basename(op.source || op.destination || "")} -> ${path.basename(op.destination || "")}`);
    }
    if (proposal.rejected.length) console.log("  rejected:", proposal.rejected.length);

    // 4. image analysis (vision model if available, measured facts otherwise) ----
    const images = [];
    for (const e of listing.entries) {
      if (e.kind === "image") images.push(e);
      if (images.length >= 2) break;
    }
    if (images.length) {
      const facts = await imageFacts(images[0].path);
      check("local image measurement", Boolean(facts && facts.width > 0), facts ? `${facts.width}x${facts.height} ${facts.avgColor} b=${facts.brightness}` : "none");
      const t2 = Date.now();
      const analysis = await analyzeFiles({
        provider,
        files: images.map((e) => ({ path: e.path, name: e.name, size: e.size, mtime: e.mtime, imageFacts: undefined })),
        onProgress: () => {},
      });
      const okCount = analysis.filter((r) => r.ok).length;
      check("image analysis", okCount > 0, `${okCount}/${analysis.length} in ${((Date.now() - t2) / 1000).toFixed(1)}s`);
      for (const r of analysis) {
        console.log(`  ${path.basename(r.path)}: ${r.ok ? `${r.summary.slice(0, 120)} | tags=${r.tags.join("/")}` : `ERROR ${r.error}`}`);
      }
      const grounded = analysis.some((r) => r.ok && /px|色|明るさ|解像/.test(r.summary));
      check("image analysis grounded in measured facts", !provider.capabilities.vision || grounded, provider.capabilities.vision ? "vision model" : "text-only model + local facts");
    } else {
      check("image analysis", false, "no images found");
    }

    // 5. natural-language search --------------------------------------------
    const t3 = Date.now();
    const nl = await naturalLanguageSearch({ provider, query: "最近更新された画像ファイル" });
    check("NL search", Boolean(nl.query && nl.interpretation), `kinds=${JSON.stringify(nl.query.kinds)} text="${nl.query.text}" in ${((Date.now() - t3) / 1000).toFixed(1)}s`);
    console.log("  interpretation:", nl.interpretation.slice(0, 120).replace(/\s+/g, " "));

    console.log(`\ntotal ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    console.error("LEMONADE TEST ERROR:", err);
    failures++;
  } finally {
    console.log(`\n${failures ? "LEMONADE FAILED" : "LEMONADE OK"} — ${results.length - failures}/${results.length} checks`);
    setTimeout(() => app.exit(failures ? 1 : 0), 150);
  }
});
