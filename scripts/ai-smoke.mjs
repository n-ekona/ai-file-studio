// End-to-end AI pipeline test against a local OpenAI-compatible mock server.
// Run: node scripts/ai-smoke.mjs
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startMockLlm } from "./mock-llm.mjs";
import { StudioDb } from "../electron/services/db.mjs";
import { listFolder, statPaths } from "../electron/services/fs-service.mjs";
import { OpenAICompatibleProvider, capabilitiesFor } from "../electron/services/ai/providers.mjs";
import { createToolRunner } from "../electron/services/ai/tools.mjs";
import { analyzeFiles, naturalLanguageSearch, proposeOrganization, runChat } from "../electron/services/ai/agent.mjs";
import { planOperations } from "../electron/services/operations.mjs";

const { server, port } = await startMockLlm(13999);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "afs-ai-"));
const root = tmp;

// Fixture folder with a couple of files.
fs.writeFileSync(path.join(root, "IMG_001.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
fs.writeFileSync(path.join(root, "movie_final.mp4"), Buffer.alloc(2048));
fs.writeFileSync(path.join(root, "keep.txt"), "hello");

const db = await new StudioDb(path.join(root, "index.sqlite")).init();
db.upsertFiles([
  { path: path.join(root, "movie_final.mp4"), name: "movie_final.mp4", dir: root, ext: "mp4", kind: "video", size: 2_000_000_000, mtime: Date.now(), ctime: Date.now() },
]);

const provider = new OpenAICompatibleProvider(
  {
    id: "mock",
    name: "Mock LLM",
    endpoint: `http://127.0.0.1:${port}/v1`,
    model: "mock-model",
    local: true,
    temperature: 0.1,
    maxTokens: 1024,
    capabilities: capabilitiesFor("mock-vision"),
  },
  "",
);

// 1) connectivity + model list
const test = await provider.test();
assert.ok(test.ok && test.models.includes("mock-model"), "models listed");

// 2) plain chat
const chat = await provider.chat({ messages: [{ role: "user", content: "こんにちは" }] });
assert.match(chat.content, /モック応答/, "chat response");

// 3) whitelisted tool runner (no shell, path-guarded)
const tools = createToolRunner({
  db,
  listFolder,
  statPaths,
  allowedRoots: [root],
});
const listResult = await tools.run("list_directory", JSON.stringify({ path: root }));
assert.ok(listResult.entries.some((e) => e.name === "IMG_001.png"), "tool lists files");
const blocked = await tools.run("list_directory", JSON.stringify({ path: "C:\\Windows" }));
assert.ok(blocked.error?.includes("許可されていない"), "tool rejects outside folder");
const unknown = await tools.run("run_shell", "{}");
assert.ok(unknown.error?.includes("未定義"), "unknown tool rejected");

// 4) agent loop with a tool call
const agent = await runChat({
  provider,
  messages: [{ role: "user", content: "このフォルダには何が入ってる？" }],
  tools,
  context: { viewLabel: "test", path: root, roots: [root], total: 3 },
});
assert.strictEqual(agent.trace[0].name, "folder_summary", "tool executed in loop");
assert.ok(agent.text.length > 0, "agent answered");

// 4b) write tools: the model can queue file operations, but nothing changes until approval.
const writeTools = createToolRunner({
  db,
  listFolder,
  statPaths,
  allowedRoots: [root],
  allowWrite: true,
});
const { executePlanned, undoOperation } = await import("../electron/services/operations.mjs");
const moveSource = path.join(root, "IMG_001.png");
const moveTarget = path.join(root, "01_Images");
const fakeWriteProvider = {
  config: { model: "fake-model", temperature: 0 },
  capabilities: capabilitiesFor("mock-vision"),
  isLocal: true,
  label: "Fake",
  async chat({ messages }) {
    if (messages.some((m) => m.role === "tool")) {
      return { content: "移動の操作を用意しました。実行ボタンで反映できます。" };
    }
    return {
      content: "",
      toolCalls: [
        {
          id: "call_move",
          type: "function",
          function: {
            name: "move_files",
            arguments: JSON.stringify({
              items: [{ source: moveSource, destination: moveTarget, reason: "画像" }],
            }),
          },
        },
      ],
    };
  },
};
const chatWithWrites = await runChat({
  provider: fakeWriteProvider,
  messages: [{ role: "user", content: "IMG_001.png を 01_Images に移動して" }],
  tools: writeTools,
  context: { viewLabel: "test", path: root, roots: [root], total: 3 },
});
assert.strictEqual(chatWithWrites.actions.length, 1, "write tool queued one action");
assert.ok(fs.existsSync(moveSource), "nothing moved before approval");

// a path outside the allowed roots is refused instead of queued
const outside = await writeTools.run(
  "move_files",
  JSON.stringify({ items: [{ source: "C:\\Windows\\notepad.exe", destination: moveTarget }] }),
);
assert.strictEqual(outside.queued, 0, "outside path refused");
assert.ok(outside.rejected[0].error.includes("許可されていない"), "refusal explains why");

// approval → execute → undo restores the previous state
const approved = await planOperations(chatWithWrites.actions, { allowedRoots: [root] });
const outcome = await executePlanned(approved, { shell: null, db, title: "AI操作" });
assert.strictEqual(outcome.okCount, 1, "approved move executed");
assert.ok(fs.existsSync(path.join(moveTarget, "IMG_001.png")), "file is in the new folder");
assert.strictEqual(outcome.entry.title, "AI操作", "operation logged with its title");
await undoOperation(db, outcome.entry, { allowedRoots: [root] });
assert.ok(fs.existsSync(moveSource), "undo restored the original file");
assert.ok(!fs.existsSync(moveTarget), "undo removed the created folder");

// 5) organize proposal: invalid/unapproved operations must be filtered or downgraded
const listing = await listFolder(root, { offset: 0, limit: 100 });
const proposal = await proposeOrganization({ provider, root, entries: listing.entries, instruction: "整理して" });
assert.ok(proposal.operations.length > 0, "proposal has operations");
assert.ok(!proposal.operations.some((o) => o.type === "delete"), "delete rejected by proposal validation");
assert.ok(proposal.rejected.some((r) => r.reason.includes("削除")), "delete recorded as rejected");
assert.ok(proposal.rejected.some((r) => r.reason.includes("存在しない")), "unknown path rejected");
assert.ok(proposal.operations.some((o) => o.type === "create_folder"), "folder creation proposed");
const lowConfidence = proposal.operations.filter((o) => (o.confidence ?? 1) < 0.6);
assert.ok(lowConfidence.length > 0, "low-confidence operations preserved for user review");

// 6) the plan/validate layer rejects out-of-scope paths too
const planned = await planOperations(proposal.operations, { allowedRoots: [root] });
assert.ok(planned.some((p) => p.ok), "valid ops planned");
assert.strictEqual(planned.filter((p) => !p.ok).length, 0, "all proposed ops are inside the allowed root");

// 7) multimodal analysis (image path) + tag generation
const analyzed = await analyzeFiles({
  provider,
  files: [{ path: path.join(root, "IMG_001.png"), name: "IMG_001.png", size: 8, mtime: Date.now() }],
});
assert.strictEqual(analyzed.length, 1, "one analysis result");
assert.strictEqual(analyzed[0].ok, true, analyzed[0].error || "analysis ok");
assert.deepStrictEqual(analyzed[0].tags, ["テスト", "画像"], "tags returned");
assert.strictEqual(analyzed[0].multimodal, true, "vision request used");

// 8) natural language -> structured local search
const nl = await naturalLanguageSearch({ provider, query: "1GB以上ある動画" });
assert.deepStrictEqual(nl.query.kinds, ["video"], "kind mapped");
assert.strictEqual(nl.query.minSize, 1024 ** 3, "size threshold mapped");
const hits = db.search({ ...nl.query, roots: [root] });
assert.strictEqual(hits.length, 1, "local search applied NL filters");

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("AI SMOKE OK");
