// Local SQLite index (sql.js WASM build — a real .sqlite file, zero native build steps,
// so the app installs on any Windows machine without a compiler).
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import initSqlJs from "sql.js";

const require = createRequire(import.meta.url);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, name TEXT, dir TEXT, ext TEXT, kind TEXT,
  size INTEGER, mtime INTEGER, ctime INTEGER, indexed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_files_kind ON files(kind);
CREATE INDEX IF NOT EXISTS idx_files_mtime ON files(mtime);
CREATE INDEX IF NOT EXISTS idx_files_size ON files(size);
CREATE INDEX IF NOT EXISTS idx_files_dir ON files(dir);
CREATE TABLE IF NOT EXISTS tags (
  file_path TEXT, tag TEXT, source TEXT DEFAULT 'user', confidence REAL,
  created_at INTEGER, PRIMARY KEY(file_path, tag, source)
);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
CREATE TABLE IF NOT EXISTS insights (
  file_path TEXT PRIMARY KEY, summary TEXT, tags TEXT, model TEXT,
  confidence REAL, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY, name TEXT, icon TEXT, color TEXT, roots TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS smart_views (
  id TEXT PRIMARY KEY, name TEXT, icon TEXT, query TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS operations (
  id TEXT PRIMARY KEY, at INTEGER, kind TEXT, title TEXT, detail TEXT,
  undo TEXT, undone INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, config TEXT, secret BLOB);
CREATE TABLE IF NOT EXISTS scan_state (root TEXT PRIMARY KEY, at INTEGER, files INTEGER);
`;

export class StudioDb {
  constructor(filePath) {
    this.filePath = filePath;
    this.db = null;
    this.dirty = false;
    this.timer = null;
  }

  async init() {
    const wasm = require.resolve("sql.js/dist/sql-wasm.wasm");
    const SQL = await initSqlJs({ locateFile: () => wasm });
    let buf = null;
    try {
      buf = await fsp.readFile(this.filePath);
    } catch {
      buf = null;
    }
    this.db = buf && buf.length ? new SQL.Database(buf) : new SQL.Database();
    this.db.run(SCHEMA);
    this.persistNow();
    return this;
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  run(sql, params = []) {
    this.db.run(sql, params);
    this.touch();
  }

  touch() {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.persistNow();
    }, 1200);
  }

  persistNow() {
    if (!this.db) return;
    try {
      const data = Buffer.from(this.db.export());
      const tmp = `${this.filePath}.tmp`;
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, this.filePath);
      this.dirty = false;
    } catch (err) {
      console.error("[db] persist failed:", err.message);
    }
  }

  // ---------- files / index ----------
  upsertFiles(rows) {
    if (!rows.length) return;
    this.db.run("BEGIN");
    const stmt = this.db.prepare(
      `INSERT INTO files (path,name,dir,ext,kind,size,mtime,ctime,indexed_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(path) DO UPDATE SET name=excluded.name, dir=excluded.dir, ext=excluded.ext,
         kind=excluded.kind, size=excluded.size, mtime=excluded.mtime, ctime=excluded.ctime,
         indexed_at=excluded.indexed_at`,
    );
    const now = Date.now();
    try {
      for (const r of rows) {
        stmt.run([r.path, r.name, r.dir, r.ext, r.kind, r.size, r.mtime, r.ctime, now]);
      }
    } finally {
      stmt.free();
      this.db.run("COMMIT");
    }
    this.touch();
  }

  removeFile(filePath) {
    this.run("DELETE FROM files WHERE path = ?", [filePath]);
  }

  recordScan(root, count) {
    this.run("INSERT OR REPLACE INTO scan_state VALUES (?,?,?)", [root, Date.now(), count]);
  }

  scanStates() {
    return this.all("SELECT * FROM scan_state ORDER BY at DESC");
  }

  /** Structured search over the local index. Never touches the network. */
  search(q = {}) {
    const where = [];
    const params = [];
    const like = (v) => `%${String(v).toLowerCase()}%`;
    if (q.text) {
      where.push(
        `(lower(f.name) LIKE ? OR lower(f.path) LIKE ? OR lower(COALESCE(i.summary,'')) LIKE ?
          OR EXISTS (SELECT 1 FROM tags t WHERE t.file_path = f.path AND lower(t.tag) LIKE ?))`,
      );
      params.push(like(q.text), like(q.text), like(q.text), like(q.text));
    }
    if (q.kinds?.length) {
      where.push(`f.kind IN (${q.kinds.map(() => "?").join(",")})`);
      params.push(...q.kinds);
    }
    if (q.exts?.length) {
      where.push(`f.ext IN (${q.exts.map(() => "?").join(",")})`);
      params.push(...q.exts);
    }
    if (q.tags?.length) {
      where.push(
        `EXISTS (SELECT 1 FROM tags t WHERE t.file_path = f.path AND lower(t.tag) IN (${q.tags
          .map(() => "?")
          .join(",")}))`,
      );
      params.push(...q.tags.map((t) => String(t).toLowerCase().replace(/^#/, "")));
    }
    if (typeof q.minSize === "number") {
      where.push("f.size >= ?");
      params.push(q.minSize);
    }
    if (typeof q.maxSize === "number") {
      where.push("f.size <= ?");
      params.push(q.maxSize);
    }
    if (typeof q.modifiedAfter === "number") {
      where.push("f.mtime >= ?");
      params.push(q.modifiedAfter);
    }
    if (typeof q.modifiedBefore === "number") {
      where.push("f.mtime <= ?");
      params.push(q.modifiedBefore);
    }
    if (q.roots?.length) {
      where.push(`(${q.roots.map(() => "(lower(f.path) LIKE ? ESCAPE '\\')").join(" OR ")})`);
      params.push(...q.roots.map((r) => likePrefix(r)));
    }
    if (q.hasInsight) where.push("i.file_path IS NOT NULL");
    if (q.untagged) where.push("NOT EXISTS (SELECT 1 FROM tags t WHERE t.file_path = f.path)");

    const orderSql =
      q.orderBy === "size" ? "f.size DESC" :
      q.orderBy === "name" ? "f.name ASC" :
      q.orderBy === "mtime_asc" ? "f.mtime ASC" : "f.mtime DESC";
    const limit = Math.min(Math.max(q.limit || 2000, 1), 20000);
    const sql = `SELECT f.*, i.summary AS ai_summary, i.confidence AS ai_confidence
                 FROM files f LEFT JOIN insights i ON i.file_path = f.path
                 ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY ${orderSql} LIMIT ${limit}`;
    return this.all(sql, params).map((r) => ({
      path: r.path, name: r.name, ext: r.ext, kind: r.kind, size: r.size,
      mtime: r.mtime, ctime: r.ctime, isDir: false, aiSummary: r.ai_summary || null,
      aiConfidence: r.ai_confidence ?? null,
    }));
  }

  countsByKind(roots = []) {
    const params = [];
    let where = "";
    if (roots.length) {
      where = `WHERE ${roots.map(() => "(lower(dir) LIKE ? ESCAPE '\\')").join(" OR ")}`;
      params.push(...roots.map((r) => likePrefix(r)));
    }
    return this.all(`SELECT kind, COUNT(*) as count, SUM(size) as size FROM files ${where} GROUP BY kind`, params);
  }

  // ---------- tags / insights ----------
  setTag(filePath, tag, source = "user", confidence = null) {
    const clean = String(tag).trim().replace(/^#/, "");
    if (!clean) return;
    this.run("INSERT OR REPLACE INTO tags (file_path,tag,source,confidence,created_at) VALUES (?,?,?,?,?)", [
      filePath, clean, source, confidence, Date.now(),
    ]);
  }

  removeTag(filePath, tag, source = "user") {
    this.run("DELETE FROM tags WHERE file_path = ? AND tag = ? AND source = ?", [filePath, tag, source]);
  }

  tagsFor(paths) {
    if (!paths.length) return {};
    const placeholders = paths.map(() => "?").join(",");
    const rows = this.all(`SELECT * FROM tags WHERE file_path IN (${placeholders})`, paths);
    const out = {};
    for (const r of rows) {
      out[r.file_path] ||= [];
      out[r.file_path].push({ tag: r.tag, source: r.source, confidence: r.confidence });
    }
    return out;
  }

  allTags() {
    return this.all(
      "SELECT tag, COUNT(*) as count, SUM(CASE WHEN source='ai' THEN 1 ELSE 0 END) as ai FROM tags GROUP BY tag ORDER BY count DESC LIMIT 200",
    );
  }

  setInsight(filePath, { summary, tags = [], model, confidence }) {
    this.run(
      "INSERT OR REPLACE INTO insights (file_path,summary,tags,model,confidence,created_at) VALUES (?,?,?,?,?,?)",
      [filePath, summary || "", JSON.stringify(tags), model || "", confidence ?? null, Date.now()],
    );
  }

  insightFor(filePath) {
    const row = this.get("SELECT * FROM insights WHERE file_path = ?", [filePath]);
    if (!row) return null;
    return { ...row, tags: safeJson(row.tags, []) };
  }

  // ---------- workspaces / smart views ----------
  getWorkspaces() {
    return this.all("SELECT * FROM workspaces ORDER BY created_at ASC").map((r) => ({
      id: r.id, name: r.name, icon: r.icon, color: r.color, roots: safeJson(r.roots, []),
    }));
  }

  saveWorkspace(ws) {
    this.run("INSERT OR REPLACE INTO workspaces VALUES (?,?,?,?,?,?)", [
      ws.id, ws.name, ws.icon || "⭐", ws.color || "#6ea8fe", JSON.stringify(ws.roots || []), ws.createdAt || Date.now(),
    ]);
  }

  deleteWorkspace(id) {
    this.run("DELETE FROM workspaces WHERE id = ?", [id]);
  }

  /** Persist the sidebar order. created_at is the sort key and is not shown anywhere. */
  reorderWorkspaces(ids) {
    const base = Date.now();
    ids.forEach((id, index) => {
      this.run("UPDATE workspaces SET created_at = ? WHERE id = ?", [base + index, id]);
    });
  }

  getSmartViews() {
    return this.all("SELECT * FROM smart_views ORDER BY created_at ASC").map((r) => ({
      id: r.id, name: r.name, icon: r.icon, query: safeJson(r.query, {}),
    }));
  }

  saveSmartView(v) {
    this.run("INSERT OR REPLACE INTO smart_views VALUES (?,?,?,?,?)", [
      v.id, v.name, v.icon || "🔎", JSON.stringify(v.query || {}), Date.now(),
    ]);
  }

  deleteSmartView(id) {
    this.run("DELETE FROM smart_views WHERE id = ?", [id]);
  }

  // ---------- settings / providers ----------
  getSetting(key, fallback = null) {
    const row = this.get("SELECT value FROM settings WHERE key = ?", [key]);
    return row ? safeJson(row.value, fallback) : fallback;
  }

  setSetting(key, value) {
    this.run("INSERT OR REPLACE INTO settings VALUES (?,?)", [key, JSON.stringify(value)]);
  }

  getProviders() {
    return this.all("SELECT id, config FROM providers").map((r) => safeJson(r.config, null)).filter(Boolean);
  }

  saveProvider(config, secretBlob = undefined) {
    const existing = this.get("SELECT secret FROM providers WHERE id = ?", [config.id]);
    const secret = secretBlob === undefined ? existing?.secret ?? null : secretBlob;
    this.run("INSERT OR REPLACE INTO providers (id, config, secret) VALUES (?,?,?)", [
      config.id, JSON.stringify(config), secret,
    ]);
  }

  getSecret(providerId) {
    const row = this.get("SELECT secret FROM providers WHERE id = ?", [providerId]);
    return row?.secret || null;
  }

  deleteProvider(id) {
    this.run("DELETE FROM providers WHERE id = ?", [id]);
  }

  // ---------- operations log ----------
  addOperation(op) {
    this.run("INSERT INTO operations (id,at,kind,title,detail,undo,undone) VALUES (?,?,?,?,?,?,0)", [
      op.id, op.at, op.kind, op.title, op.detail, JSON.stringify(op.undo || null),
    ]);
  }

  listOperations(limit = 100) {
    return this.all("SELECT * FROM operations ORDER BY at DESC LIMIT " + limit).map((r) => ({
      id: r.id, at: r.at, kind: r.kind, title: r.title, detail: r.detail,
      undo: safeJson(r.undo, null), undone: Boolean(r.undone),
    }));
  }

  markOperationUndone(id) {
    this.run("UPDATE operations SET undone = 1 WHERE id = ?", [id]);
  }
}

/** Escape LIKE metacharacters so a Windows path prefix matches literally. */
function likePrefix(root) {
  const escaped = String(root).toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`);
  return `${escaped}%`;
}

function safeJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
