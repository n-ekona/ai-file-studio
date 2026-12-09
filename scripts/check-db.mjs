import initSqlJs from "sql.js";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const wasm = require.resolve("sql.js/dist/sql-wasm.wasm");
const SQL = await initSqlJs({ locateFile: () => wasm });

const dbPath = process.argv[2] || "C:\\Users\\nekoNA\\AppData\\Roaming/AI File Studio/index.sqlite";
if (!fs.existsSync(dbPath)) {
  console.error("DB not found at:", dbPath);
  process.exit(2);
}

const buf = fs.readFileSync(dbPath);
const db = new SQL.Database(buf);

function rows(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    return out;
  } finally {
    stmt.free();
  }
}

console.log("DB:", dbPath);
console.log("\n[files_total]");
for (const r of rows("SELECT COUNT(*) AS c FROM files")) console.log("total =", r.c);

console.log("\n[by_kind]");
for (const r of rows("SELECT kind, COUNT(*) AS c, SUM(size) AS s FROM files GROUP BY kind ORDER BY c DESC")) {
  console.log(`${r.kind} | count=${r.c} | size=${r.s ?? 0}`);
}

console.log("\n[scan_states]");
for (const r of rows("SELECT root, at, files FROM scan_state ORDER BY at DESC LIMIT 20")) {
  console.log(`root=${r.root} at=${r.at} files=${r.files}`);
}

console.log("\n[settings_app]");
for (const r of rows("SELECT value FROM settings WHERE key='app'")) {
  console.log(JSON.stringify(r.value, null, 2));
}

db.close();
