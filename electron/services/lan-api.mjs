// LAN API for the iOS app. Bearer-token authenticated, and every path is limited to
// the folders the desktop app already allows AI to touch. Nothing here bypasses the
// normal validation/approval pipeline: execute() still plans and validates each op.
import fs from "node:fs";
import http from "node:http";
import crypto from "node:crypto";
import { assertAllowed } from "./operations.mjs";
import { mimeOf } from "./kinds.mjs";

const MAX_BODY = 2 * 1024 * 1024;

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("リクエストが大きすぎます"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("JSONを解釈できませんでした"));
      }
    });
    req.on("error", reject);
  });
}

function givenToken(req) {
  const auth = String(req.headers.authorization || "");
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return String(req.headers["x-aifs-token"] || "").trim();
}

function sameToken(given, expected) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(String(expected || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createLanApiServer({
  token,
  version = "",
  port = 47831,
  host = "0.0.0.0",
  allowedRoots = () => [],
  workspaces = () => [],
  listFolder,
  thumbs,
  search,
  propose,
  execute,
  onLog = () => {},
}) {
  let server = null;
  let actualPort = Number(port) || 47831;

  const guard = (target) => {
    try {
      return assertAllowed(target, allowedRoots(), { write: false });
    } catch (err) {
      err.status = 403;
      throw err;
    }
  };

  const route = async (req, res) => {
    if (!sameToken(givenToken(req), token)) {
      sendJson(res, 401, { error: "認証に失敗しました。iOSアプリのトークンを確認してください。" });
      return;
    }
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const query = url.searchParams;

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, { ok: true, name: "AI File Studio", version, roots: allowedRoots() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/roots") {
      sendJson(res, 200, { roots: allowedRoots(), workspaces: workspaces() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/list") {
      const target = guard(query.get("path") || "");
      const offset = Math.max(0, Number(query.get("offset")) || 0);
      const limit = Math.min(1000, Math.max(1, Number(query.get("limit")) || 200));
      const listing = await listFolder(target, { offset, limit, sort: "name", order: "asc" });
      sendJson(res, 200, listing);
      return;
    }

    if (req.method === "GET" && pathname === "/api/file") {
      const target = guard(query.get("path") || "");
      const stat = await fs.promises.stat(target);
      if (!stat.isFile()) {
        sendJson(res, 404, { error: "ファイルが見つかりません" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": mimeOf(target),
        "Content-Length": stat.size,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(target).pipe(res);
      return;
    }

    if (req.method === "GET" && pathname === "/api/thumb") {
      const target = guard(query.get("path") || "");
      const px = Math.min(512, Math.max(64, Number(query.get("px")) || 256));
      const hit = await thumbs.get(target, { px });
      const stat = await fs.promises.stat(hit.path);
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": stat.size,
        "Cache-Control": "no-store",
      });
      fs.createReadStream(hit.path).pipe(res);
      return;
    }

    if (req.method === "POST" && pathname === "/api/ai/search") {
      const body = await readJson(req);
      const text = String(body.query || "").trim();
      if (!text) {
        sendJson(res, 400, { error: "query が必要です" });
        return;
      }
      sendJson(res, 200, await search(text));
      return;
    }

    if (req.method === "POST" && pathname === "/api/ai/propose") {
      const body = await readJson(req);
      const root = guard(body.root || "");
      const instruction = String(body.instruction || "");
      sendJson(res, 200, await propose(root, instruction));
      return;
    }

    if (req.method === "POST" && pathname === "/api/ops/execute") {
      const body = await readJson(req);
      const operations = Array.isArray(body.operations) ? body.operations : [];
      if (!operations.length) {
        sendJson(res, 400, { error: "operations が空です" });
        return;
      }
      const root = body.root ? guard(body.root) : undefined;
      sendJson(res, 200, await execute({ root, operations }));
      return;
    }

    sendJson(res, 404, { error: "エンドポイントがありません" });
  };

  const handler = async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      const status = err?.status || 400;
      onLog(`${req.method} ${req.url} -> ${status} ${err?.message || err}`);
      if (!res.headersSent) sendJson(res, status, { error: err?.message || "エラーが発生しました" });
      else res.end();
    }
  };

  return {
    get port() {
      return actualPort;
    },
    async start() {
      if (server) return { port: actualPort };
      server = http.createServer(handler);
      server.keepAliveTimeout = 65_000;
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(Number(port) || 47831, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      actualPort = server.address().port;
      return { port: actualPort };
    },
    async stop() {
      if (!server) return;
      const current = server;
      server = null;
      await new Promise((resolve) => current.close(() => resolve()));
    },
  };
}
