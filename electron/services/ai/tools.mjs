// The only tools the model is ever allowed to touch. There is no shell, no eval and no
// arbitrary path write: reads and writes are bounded to permitted roots. Write tools do
// not touch the disk — they queue validated operations that the user must approve.
import path from "node:path";
import { assertAllowed, normalizePath, planOperations } from "../operations.mjs";
import { kindOf } from "../kinds.mjs";

export const TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "フォルダ直下のファイルとフォルダを一覧する。メタデータ(サイズ/更新日時/種類)を返す。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "一覧するフォルダの絶対パス" },
          kind: { type: "string", description: "image/video/audio/model3d/document/code で絞り込み（任意）" },
          limit: { type: "number", description: "最大件数（既定80）" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description:
        "ローカルインデックスを検索する。ファイル名/パス/AI説明を部分一致で検索し、種類・サイズ・更新日・タグで絞り込める。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "検索語（ファイル名・パス・タグ・AI説明に部分一致）" },
          kinds: { type: "array", items: { type: "string" } },
          tags: { type: "array", items: { type: "string" } },
          min_size_mb: { type: "number" },
          max_size_mb: { type: "number" },
          modified_within_days: { type: "number" },
          limit: { type: "number" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_file_metadata",
      description: "指定ファイルの詳細メタデータ（サイズ、作成日時、更新日時、種類、AI解析結果）を返す。",
      parameters: {
        type: "object",
        properties: { paths: { type: "array", items: { type: "string" } } },
        required: ["paths"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "folder_summary",
      description: "フォルダ内の種類別ファイル数と合計サイズを集計する。",
      parameters: {
        type: "object",
        properties: { roots: { type: "array", items: { type: "string" } } },
        required: ["roots"],
      },
    },
  },
];

/**
 * Mutating tools. Calling one never changes a file: it validates the request and appends
 * it to a queue the renderer shows as an approval card. Execution happens only after the
 * user presses 実行, through the same plan/execute/undo pipeline as manual operations.
 */
export const WRITE_TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "move_files",
      description:
        "ファイルやフォルダを移動する。ユーザーが承認したときだけ実際に移動される。items は必ず {source, destination} オブジェクトの配列。destination は移動先フォルダの絶対パス。source に「フォルダ\*」を指定するとそのフォルダの中身すべてを対象にする。destination 省略時は source の親フォルダを移動先と推定する。",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            description: "移動する項目（1件以上）",
            items: {
              type: "object",
              properties: {
                source: { type: "string", description: "移動するファイルの絶対パス" },
                destination: { type: "string", description: "移動先フォルダの絶対パス、または新しいフルパス" },
                reason: { type: "string", description: "移動する理由（短く）" },
              },
              required: ["source", "destination"],
            },
          },
          reason: { type: "string", description: "全体の理由（任意）" },
        },
        required: ["items"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "copy_files",
      description:
        "ファイルやフォルダをコピーする（元はそのまま）。ユーザーの承認後に実行される。items は必ず {source, destination} オブジェクトの配列。destination はコピー先フォルダの絶対パス。source に「フォルダ\*」を指定するとそのフォルダの中身すべてを対象にする。",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                source: { type: "string", description: "コピー元の絶対パス" },
                destination: { type: "string", description: "コピー先フォルダ、または新しいフルパス" },
                reason: { type: "string" },
              },
              required: ["source", "destination"],
            },
          },
          reason: { type: "string" },
        },
        required: ["items"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_folder",
      description: "フォルダを作成する。ユーザーの承認後に実行される。",
      parameters: {
        type: "object",
        properties: {
          parent: { type: "string", description: "作成先の親フォルダの絶対パス" },
          name: { type: "string", description: "新しいフォルダ名（パス記号は不可）" },
          reason: { type: "string" },
        },
        required: ["parent", "name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "rename_file",
      description: "ファイルやフォルダの名前を変更する。ユーザーの承認後に実行される。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "名前を変える対象の絶対パス" },
          new_name: { type: "string", description: "新しい名前（拡張子を含めたファイル名）" },
          reason: { type: "string" },
        },
        required: ["path", "new_name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "trash_items",
      description:
        "ファイルやフォルダをごみ箱へ移動する（完全削除はしない）。ユーザーの承認後に実行される。空になったフォルダの削除にも使える。items は {source, reason} の配列。",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                source: { type: "string", description: "ゴミ箱へ移動するファイル/フォルダの絶対パス" },
                reason: { type: "string" },
              },
              required: ["source"],
            },
          },
          reason: { type: "string" },
        },
        required: ["items"],
      },
    },
  },
];

const fmtSize = (n) => {
  if (!n) return "0B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)}${units[i]}`;
};

const fmtDate = (t) => (t ? new Date(t).toISOString().slice(0, 10) : "-");

export function createToolRunner({ db, listFolder, statPaths, allowedRoots, allowWrite = false }) {
  const guard = (p) => assertAllowed(p, allowedRoots);
  /** Validated operations waiting for the user's approval. Never executed here. */
  const queued = [];

  const queueAction = async (raw) => {
    const [planned] = await planOperations([raw], { allowedRoots });
    if (!planned?.ok) throw new Error(planned?.error || "操作を検証できませんでした");
    let action;
    if (planned.type === "move" || planned.type === "copy") {
      action = {
        type: planned.type,
        source: planned.source,
        destination: planned.destFile || path.join(planned.destDir, path.basename(planned.source)),
        reason: String(planned.reason || raw.reason || "").slice(0, 80),
      };
    } else if (planned.type === "rename") {
      action = {
        type: "rename",
        source: planned.source,
        destination: planned.destination,
        reason: String(planned.reason || raw.reason || "").slice(0, 80),
      };
    } else if (planned.type === "trash") {
      action = {
        type: "trash",
        source: planned.source,
        reason: String(planned.reason || raw.reason || "").slice(0, 80),
      };
    } else {
      action = {
        type: "create_folder",
        destination: planned.target,
        reason: String(planned.reason || raw.reason || "").slice(0, 80),
      };
    }
    const key = `${action.type}|${action.source || ""}|${action.destination}`.toLowerCase();
    if (!queued.some((a) => `${a.type}|${a.source || ""}|${a.destination}`.toLowerCase() === key)) {
      queued.push(action);
    }
    return action;
  };

  // Models often write `...\資料\*` to mean "the contents of this folder". Expand it to
  // the real entries so the queued operation is executable and reviewable item by item.
  const resolveWildcardDir = async (rawDir) => {
    const candidate = String(rawDir || "").trim();
    try {
      await listFolder(guard(candidate), { offset: 0, limit: 1, sort: "name", order: "asc" });
      return candidate;
    } catch {}
    const parent = path.dirname(candidate);
    const base = path.basename(candidate).replace(/フォルダ$/, "").trim();
    try {
      const listing = await listFolder(guard(parent), { offset: 0, limit: 2000, sort: "name", order: "asc" });
      const match = listing.entries.find(
        (e) => e.isDir && (e.name === base || e.name.includes(base || "資料") || e.name.includes("資料")),
      );
      if (match) return match.path;
    } catch {}
    return candidate;
  };
  // A source pattern may contain * in any segment (for example
  // L:.../WebClass/*/資料/*). Match it against the real filesystem.
  const matchWildcard = (name, segment) => {
    const parts = String(segment).split("*");
    const lower = name.toLowerCase();
    if (parts.length === 1) return lower === String(segment).toLowerCase();
    let pos = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].toLowerCase();
      if (!part) continue;
      if (i === 0) {
        if (!lower.startsWith(part)) return false;
        pos = part.length;
      } else if (i === parts.length - 1) {
        if (!lower.endsWith(part)) return false;
      } else {
        const found = lower.indexOf(part, pos);
        if (found < 0) return false;
        pos = found + part.length;
      }
    }
    return true;
  };

  const expandGlob = async (pattern) => {
    const raw = String(pattern || "").trim().split("/").join(path.sep);
    const root = path.parse(raw).root;
    if (!root) return [];
    const segments = raw.slice(root.length).split(path.sep).filter(Boolean);
    let candidates = [root];
    for (const segment of segments) {
      const next = [];
      if (!segment.includes("*") && !segment.includes("?")) {
        for (const c of candidates) next.push(path.join(c, segment));
      } else {
        for (const c of candidates) {
          try {
            const listing = await listFolder(guard(c), { offset: 0, limit: 5000, sort: "name", order: "asc" });
            for (const e of listing.entries) if (matchWildcard(e.name, segment)) next.push(e.path);
          } catch {}
        }
      }
      candidates = next;
      if (!candidates.length) return [];
    }
    return candidates;
  };

  const stripWildcardTail = (value) => {
    const raw = String(value || "").trim().split("/").join(path.sep);
    const parts = raw.split(path.sep);
    const last = parts[parts.length - 1] || "";
    if (last.includes("*") || last.includes("?")) parts.pop();
    return path.normalize(parts.join(path.sep));
  };

  /**
   * Resolve a move/copy source into concrete paths and say why nothing matched.
   * Models often guess the level of 資料, so a pattern that finds nothing gets one
   * retry one level below its parent (WebClass/資料/* -> WebClass/<教科>/資料/*).
   */
  /** Breadth-first search for folders whose name matches, so a guessed path still works. */
  const searchFoldersMatching = async (namePattern, roots, maxDepth = 4) => {
    const wanted = String(namePattern || "").toLowerCase();
    if (!wanted) return [];
    const matches = (name) =>
      /[*?]/.test(wanted) ? matchWildcard(String(name).toLowerCase(), wanted) : String(name).toLowerCase() === wanted;
    const found = [];
    let level = roots.map((r) => path.normalize(r));
    for (let depth = 0; depth < maxDepth && level.length; depth++) {
      const next = [];
      for (const dir of level) {
        let listing;
        try {
          listing = await listFolder(guard(dir), { offset: 0, limit: 2000, sort: "name", order: "asc" });
        } catch {
          continue;
        }
        for (const entry of listing.entries) {
          if (!entry.isDir) continue;
          if (matches(entry.name)) found.push(entry.path);
          else next.push(entry.path);
        }
      }
      level = next;
      if (found.length >= 50) break;
    }
    return found;
  };

  const expandSource = async (source) => {
    const value = String(source || "").trim();
    if (!value) return { paths: [], reason: "source が空です" };
    if (!value.includes("*") && !value.includes("?")) return { paths: [value], reason: null };

    const matches = await expandGlob(value);
    if (matches.length) return { paths: matches, reason: null };

    const dir = path.normalize(await resolveWildcardDir(stripWildcardTail(value)));
    const baseName = path.basename(dir);
    const parent = path.dirname(dir);

    if (baseName && !baseName.includes("*")) {
      let siblings = [];
      try {
        const listing = await listFolder(guard(parent), { offset: 0, limit: 2000, sort: "name", order: "asc" });
        siblings = listing.entries.filter((e) => e.isDir);
      } catch {
        // The guessed parent can be outside the allowed roots; keep trying below.
      }
      const nested = [];
      for (const sibling of siblings) {
        try {
          const inner = await listFolder(guard(path.join(sibling.path, baseName)), {
            offset: 0, limit: 5000, sort: "name", order: "asc",
          });
          if (inner.entries.length) nested.push(...inner.entries.map((x) => x.path));
        } catch {}
      }
      if (nested.length) return { paths: nested, reason: null, viaSibling: true };
    }

    // A guessed path such as "WebClass\資料\教科A*\資料*" fails above. When the pattern
    // names a real folder (資料) below wildcard segments, use every real folder of that name.
    const segments = String(value).split(/[\\/]+/).filter(Boolean);
    const lastLiteralIndex = segments.map((s) => !/[*?]/.test(s)).lastIndexOf(true);
    const afterLiteral = lastLiteralIndex >= 0 ? segments.slice(lastLiteralIndex + 1) : [];
    if (lastLiteralIndex >= 0 && afterLiteral.length >= 2) {
      const folders = await searchFoldersMatching(segments[lastLiteralIndex], allowedRoots);
      const contents = [];
      for (const folder of folders) {
        try {
          const listing = await listFolder(guard(folder), { offset: 0, limit: 5000, sort: "name", order: "asc" });
          contents.push(...listing.entries.map((x) => x.path));
        } catch {}
      }
      if (contents.length) return { paths: contents, reason: null, viaSibling: true };
    }

    // Last resort: models often keep the folder name but invent its parent
    // ("WebClass\資料*", "WebClass\教科A\資料*"). Find real folders matching that
    // name anywhere in the allowed roots and use their contents.
    const tailSegment = segments[segments.length - 1] || "";
    if (tailSegment && /[*?]/.test(tailSegment)) {
      const folders = await searchFoldersMatching(tailSegment, allowedRoots);
      const contents = [];
      for (const folder of folders) {
        try {
          const listing = await listFolder(guard(folder), { offset: 0, limit: 5000, sort: "name", order: "asc" });
          contents.push(...listing.entries.map((x) => x.path));
        } catch {}
      }
      if (contents.length) return { paths: contents, reason: null, viaSibling: true };
    }

    try {
      guard(dir);
      const listing = await listFolder(dir, { offset: 0, limit: 1, sort: "name", order: "asc" });
      if (!listing.entries.length) return { paths: [], reason: "フォルダは空です: " + dir };
    } catch (err) {
      return { paths: [], reason: err.message + ": " + dir };
    }
    return { paths: [], reason: "対象が見つかりません: " + value };
  };
  const cleanDestination = (dest) => {
    const value = String(dest || "").trim().replace(/[\\/]?\*$/, "");
    // A destination the model guessed with a wildcard in it cannot exist.
    return /[*?]/.test(value) ? "" : value;
  };

  async function queueTransfer(type, { items, reason, destination: defaultDestination, dest, to } = {}) {
    if (!Array.isArray(items) || !items.length) return { error: "items（対象ファイルの配列）が必要です" };
    const fallbackDest = defaultDestination || dest || to;
    const accepted = [];
    const rejected = [];
    for (const item of items.slice(0, 80)) {
      const source = typeof item === "string" ? item : (item?.source || item?.path || item?.from);
      let destination = typeof item === "string" ? fallbackDest : (item?.destination || item?.dest || item?.to || fallbackDest);
      if (!source) {
        rejected.push({ source, error: "source が必要です。形式: {source, destination}" });
        continue;
      }
      const expanded = await expandSource(source);
      if (!expanded.paths.length) {
        rejected.push({ source, error: expanded.reason || "移動する項目が見つかりません" });
        continue;
      }
      // A pattern that did not name an existing folder (for example .../*/資料/*) must
      // send each file to the parent of its own 資料 folder, not to one guessed path.
      const wildcard = String(source).includes("*") || String(source).includes("?");
      let patternDir = null;
      if (wildcard) {
        const candidate = path.normalize(await resolveWildcardDir(stripWildcardTail(source)));
        try {
          await listFolder(guard(candidate), { offset: 0, limit: 1, sort: "name", order: "asc" });
          if (!candidate.includes("*")) patternDir = candidate;
        } catch {}
      }
      for (const target of expanded.paths) {
        let targetDestination =
          cleanDestination(destination) ||
          (patternDir ? path.dirname(patternDir) : wildcard ? path.dirname(path.dirname(target)) : "");
        // When the source was a "<folder>/*" pattern resolved by folder name, "move the
        // contents out" means each file's own parent folder. A destination the model
        // guessed (WebClass, WebClass\教科A) would pile every subject together or invent
        // a folder that does not exist, so the real subject folder always wins here.
        if (expanded.viaSibling) {
          targetDestination = path.dirname(path.dirname(target));
        }
        if (!targetDestination) {
          rejected.push({ source: target, error: "移動先が特定できません" });
          continue;
        }
        try {
          accepted.push(
            await queueAction({
              type,
              source: target,
              destination: targetDestination,
              reason: (typeof item === "object" && item?.reason) || reason,
              confidence: 0.9,
            }),
          );
        } catch (err) {
          rejected.push({ source: target, error: err.message });
        }
      }
    }
    const note = rejected.length && !accepted.length
      ? "操作を用意できませんでした（" + rejected.map((r) => r.error).slice(0, 3).join(" / ") + "）。list_directory で実在するパスを確認し、source の末尾に「*」を付けて1回だけやり直してください。まだファイルは変更されていません。"
      : "ユーザーの承認待ちです。まだファイルは変更されていません。実行結果は分かりません。";
    return {
      queued: accepted.length,
      rejected,
      actions: accepted,
      note,
    };
  }

  const executors = {
    async list_directory({ path, kind, limit = 80 }) {
      const dir = guard(path);
      const listing = await listFolder(dir, { offset: 0, limit: 2000, sort: "name", order: "asc" });
      let entries = listing.entries;
      if (kind) entries = entries.filter((e) => e.kind === kind);
      return {
        path: dir,
        total: entries.length,
        entries: entries.slice(0, Math.min(limit, 300)).map((e) => ({
          name: e.name,
          path: e.path,
          type: e.isDir ? "folder" : e.kind,
          size: e.size,
          sizeText: fmtSize(e.size),
          modified: fmtDate(e.mtime),
          ext: e.ext,
        })),
        omitted: Math.max(0, entries.length - Math.min(limit, 300)),
      };
    },

    async search_files({ text, kinds, tags, min_size_mb, max_size_mb, modified_within_days, limit = 60 }) {
      const query = {
        text,
        kinds,
        tags,
        minSize: min_size_mb ? Math.round(min_size_mb * 1024 * 1024) : undefined,
        maxSize: max_size_mb ? Math.round(max_size_mb * 1024 * 1024) : undefined,
        modifiedAfter: modified_within_days ? Date.now() - modified_within_days * 86400_000 : undefined,
        roots: allowedRoots,
        limit: Math.min(limit, 200),
      };
      const rows = db.search(query);
      return {
        query,
        count: rows.length,
        entries: rows.map((r) => ({
          name: r.name,
          path: r.path,
          type: r.kind,
          sizeText: fmtSize(r.size),
          modified: fmtDate(r.mtime),
          aiSummary: r.aiSummary || undefined,
        })),
      };
    },

    async get_file_metadata({ paths = [] }) {
      const list = paths.slice(0, 40).map((p) => guard(p));
      const stats = await statPaths(list);
      return {
        files: stats.map((s) => {
          const insight = db.insightFor(s.path);
          const tags = db.tagsFor([s.path])[s.path] || [];
          return {
            path: s.path,
            name: s.name,
            type: s.isDir ? "folder" : s.kind,
            sizeText: fmtSize(s.size),
            created: fmtDate(s.ctime),
            modified: fmtDate(s.mtime),
            tags: tags.map((t) => `#${t.tag}`),
            aiSummary: insight?.summary || null,
          };
        }),
      };
    },

    async move_files(args) {
      return queueTransfer("move", args);
    },

    async copy_files(args) {
      return queueTransfer("copy", args);
    },

    async create_folder({ parent, name, reason } = {}) {
      const folderName = String(name || "").trim();
      if (!parent || !folderName) return { error: "parent と name が必要です" };
      if (folderName.includes("/") || folderName.includes("\\")) {
        return { error: "name にパス記号は使えません（作成先は parent で指定してください）" };
      }
      try {
        const action = await queueAction({
          type: "create_folder",
          destination: path.join(guard(parent), folderName),
          reason,
        });
        return {
          queued: 1,
          actions: [action],
          note: "ユーザーの承認待ちです。まだフォルダは作成されていません。",
        };
      } catch (err) {
        return { error: err.message };
      }
    },

    async trash_items({ items, reason } = {}) {
      if (!Array.isArray(items) || !items.length) return { error: "items（対象の配列）が必要です" };
      const accepted = [];
      const rejected = [];
      for (const item of items.slice(0, 200)) {
        const source = typeof item === "string" ? item : (item?.source || item?.path);
        if (!source) {
          rejected.push({ source, error: "source が必要です" });
          continue;
        }
        const expanded = await expandSource(source);
        if (!expanded.paths.length) {
          rejected.push({ source, error: expanded.reason || "対象が見つかりません" });
          continue;
        }
        for (const target of expanded.paths) {
          try {
            // Models invent paths like subfolder1; never show an approval card for those.
            const stats = await statPaths([target]).catch(() => []);
            const found = stats.find((s) => s && !s.error);
            if (!found) {
              rejected.push({ source: target, error: "実在しないパスです。list_directory で実際のフォルダを確認してください。" });
              continue;
            }
            accepted.push(
              await queueAction({
                type: "trash",
                source: target,
                reason: (typeof item === "object" && item?.reason) || reason,
              }),
            );
          } catch (err) {
            rejected.push({ source: target, error: err.message });
          }
        }
      }
      return {
        queued: accepted.length,
        rejected,
        actions: accepted,
        note: rejected.length && !accepted.length
          ? "操作を用意できませんでした（" + rejected.map((r) => r.error).slice(0, 3).join(" / ") + "）。まだファイルは変更されていません。"
          : "ユーザーの承認待ちです。まだ何も削除されていません。",
      };
    },

    async rename_file({ path: target, new_name, reason } = {}) {
      const newName = String(new_name || "").trim();
      if (!target || !newName) return { error: "path と new_name が必要です" };
      if (newName.includes("/") || newName.includes("\\")) {
        return { error: "new_name にパス記号は使えません" };
      }
      try {
        const source = guard(target);
        const action = await queueAction({
          type: "rename",
          source,
          destination: path.join(path.dirname(source), newName),
          reason,
        });
        return {
          queued: 1,
          actions: [action],
          note: "ユーザーの承認待ちです。まだ名前は変更されていません。",
        };
      } catch (err) {
        return { error: err.message };
      }
    },

    async folder_summary({ roots = [] }) {
      const allowed = roots.length ? roots.map(guard) : allowedRoots;
      const rows = db.countsByKind(allowed);
      return {
        roots: allowed,
        total: rows.reduce((a, r) => a + r.count, 0),
        totalSize: fmtSize(rows.reduce((a, r) => a + (r.size || 0), 0)),
        byKind: rows.map((r) => ({ kind: r.kind, count: r.count, size: fmtSize(r.size || 0) })).sort((a, b) => b.count - a.count),
      };
    },
  };

  return {
    schemas: allowWrite ? [...TOOL_SCHEMAS, ...WRITE_TOOL_SCHEMAS] : TOOL_SCHEMAS,
    /** Hand the renderer every operation the model queued during this turn. */
    drainActions() {
      return allowWrite ? queued.splice(0, queued.length) : [];
    },
    async run(name, argsJson) {
      const fn = executors[name];
      if (!fn) return { error: `未定義のツールです: ${name}` };
      let args = {};
      try {
        args = typeof argsJson === "string" ? JSON.parse(argsJson || "{}") : argsJson || {};
      } catch {
        return { error: "ツール引数のJSONが不正です" };
      }
      try {
        return await fn(args);
      } catch (err) {
        return { error: err.message };
      }
    },
    /** Used by the chat UI to turn tool output into a file filter action. */
    extractFiles(result) {
      const entries = result?.entries || result?.files || [];
      return entries.filter((e) => e.path && kindOf(e.path, false) !== "folder").map((e) => e.path);
    },
    normalizePath,
  };
}

