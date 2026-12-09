// Smoke test for the main-process services (run with: node scripts/smoke.mjs)
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { StudioDb } from "../electron/services/db.mjs";
import { listFolder, listRoots, statPaths, renamePath, createFolder } from "../electron/services/fs-service.mjs";
import { planOperations, isInside, assertAllowed } from "../electron/services/operations.mjs";
import { capabilitiesFor, extractJson, normalizeEndpoint } from "../electron/services/ai/providers.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "afs-smoke-"));
const dbPath = path.join(tmp, "index.sqlite");
const db = await new StudioDb(dbPath).init();

// --- index + search
db.upsertFiles([
  { path: "D:\\Work\\a.png", name: "a.png", dir: "D:\\Work", ext: "png", kind: "image", size: 1000, mtime: Date.now(), ctime: Date.now() },
  { path: "D:\\Work\\b.mp4", name: "b.mp4", dir: "D:\\Work", ext: "mp4", kind: "video", size: 4_000_000_000, mtime: Date.now(), ctime: Date.now() },
]);
assert.strictEqual(db.search({ kinds: ["video"] }).length, 1, "kind filter");
assert.strictEqual(db.search({ minSize: 1024 ** 3 }).length, 1, "size filter");
db.setTag("D:\\Work\\b.mp4", "YouTube", "ai", 0.9);
assert.strictEqual(db.search({ tags: ["youtube"] }).length, 1, "tag filter");
assert.strictEqual(db.tagsFor(["D:\\Work\\b.mp4"])["D:\\Work\\b.mp4"][0].source, "ai", "tag source");
db.setInsight("D:\\Work\\b.mp4", { summary: "test", tags: [], model: "m", confidence: 0.7 });
assert.strictEqual(db.search({ text: "test" }).length, 1, "insight search");
assert.strictEqual(db.search({ roots: ["D:\\Work"] }).length, 2, "root prefix filter");
assert.strictEqual(db.search({ roots: ["E:\\Elsewhere"] }).length, 0, "unrelated root returns nothing");
// `_` and `%` in a path must be matched literally, not as LIKE wildcards.
db.upsertFiles([
  { path: "D:\\My_Work\\c.txt", name: "c.txt", dir: "D:\\My_Work", ext: "txt", kind: "code", size: 10, mtime: Date.now(), ctime: Date.now() },
  { path: "D:\\MyXWork\\d.txt", name: "d.txt", dir: "D:\\MyXWork", ext: "txt", kind: "code", size: 10, mtime: Date.now(), ctime: Date.now() },
]);
assert.strictEqual(db.search({ roots: ["D:\\My_Work"] }).length, 1, "LIKE wildcards escaped");
assert.strictEqual(db.search({ roots: ["D:\\My_Work"] })[0].name, "c.txt", "exact folder matched");

db.saveWorkspace({ id: "ws1", name: "W", roots: ["D:\\Work"], icon: "⭐", color: "#fff" });
assert.strictEqual(db.getWorkspaces().length, 1, "workspace roundtrip");
db.addOperation({ id: "op1", at: Date.now(), kind: "ai", title: "t", detail: "{}", undo: { steps: [], createdFolders: [] } });
assert.strictEqual(db.listOperations().length, 1, "op log");

// --- real filesystem listing against this project
const listing = await listFolder(process.cwd(), { offset: 0, limit: 5, sort: "name", order: "asc" });
assert.ok(listing.total > 3, "listing total");
assert.ok(listing.entries.length <= 5, "page size respected");
assert.ok(listing.entries.every((e) => typeof e.kind === "string"), "kind resolved");
assert.ok(listing.entries[0].isDir, "folders sort first");
const all = await listFolder(process.cwd(), { offset: 0, limit: 500, sort: "name", order: "asc" });
assert.ok(all.entries.some((e) => e.name === "package.json"), "package.json listed");
assert.ok(all.entries.some((e) => e.name === "src" && e.isDir), "directory listed as folder");
const page2 = await listFolder(process.cwd(), { offset: 5, limit: 5, sort: "name", order: "asc" });
assert.ok(!page2.entries.some((e) => listing.entries.some((x) => x.path === e.path)), "pages do not overlap");
const bySize = await listFolder(process.cwd(), { offset: 0, limit: 5, sort: "size", order: "desc" });
assert.ok(bySize.entries[0].size >= bySize.entries[bySize.entries.length - 1].size, "size sort");
const statted = await statPaths([path.join(process.cwd(), "package.json")]);
assert.strictEqual(statted[0].name, "package.json", "stat by path");
const merged = await listRoots([process.cwd(), path.join(process.cwd(), "src")], { offset: 0, limit: 10 });
assert.ok(merged.total > 10, "workspace merge");

// --- safe mutations
const folder = await createFolder(tmp, "made-by-test");
assert.ok(fs.existsSync(folder), "createFolder");
const renamed = await renamePath(folder, "renamed");
assert.ok(fs.existsSync(renamed), "rename");
try {
  assertAllowed("C:\\Windows\\System32", [tmp]);
  throw new Error("should have been rejected");
} catch (err) {
  assert.match(err.message, /許可されていない/);
}
try {
  assertAllowed(tmp + "\\..\\escape", [tmp]);
  throw new Error("should have been rejected");
} catch (err) {
  assert.match(err.message, /許可されていない/);
}
assert.ok(isInside(tmp + "\\sub\\file.txt", tmp), "containment");
const planned = await planOperations(
  [
    { type: "move", source: path.join(process.cwd(), "package.json"), destination: path.join(tmp, "x", "package.json") },
    { type: "delete", source: path.join(process.cwd(), "package.json") },
    { type: "move", source: "C:\\Windows\\notepad.exe", destination: tmp },
    { type: "format_disk" },
  ],
  { allowedRoots: [tmp, process.cwd()] },
);
assert.strictEqual(planned.filter((p) => p.ok).length, 2, "two valid ops");
assert.strictEqual(planned.find((p) => p.type === "trash")?.downgraded, true, "delete downgraded to trash");
assert.strictEqual(planned.filter((p) => !p.ok).length, 2, "invalid ops rejected");

// --- providers
assert.strictEqual(normalizeEndpoint("localhost:13305/api/v1"), "http://localhost:13305/api/v1");
assert.strictEqual(normalizeEndpoint("http://127.0.0.1:11434"), "http://127.0.0.1:11434/v1");
assert.strictEqual(capabilitiesFor("Qwen2.5-VL-7B-Instruct").vision, true, "vision detection");
assert.strictEqual(capabilitiesFor("Qwen3-4B-Instruct-GGUF").vision, false, "no vision for text model");
assert.deepStrictEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 }, "json fence");
assert.deepStrictEqual(extractJson('prose {"operations":[]} tail'), { operations: [] }, "json scan");

db.persistNow();
assert.ok(fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0, "db persisted");
fs.rmSync(tmp, { recursive: true, force: true });
console.log("SMOKE OK");
