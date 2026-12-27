// Calendar integrations: Google Calendar (OAuth loopback) and Notion (internal token).
// Tokens are encrypted with Electron safeStorage (Windows DPAPI) before they reach the DB.
import { safeStorage, shell } from "electron";
import crypto from "node:crypto";
import http from "node:http";

const SETTING_KEY = "integrations";
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const NOTION_VERSION = "2022-06-28";

let activeGoogleServer = null;

function textOf(rich) {
  if (!Array.isArray(rich)) return "";
  return rich.map((r) => r?.plain_text || r?.text?.content || "").join("");
}

export function makeIntegrations(db) {
  function readConfig() {
    const stored = db.getSetting(SETTING_KEY, null);
    if (!stored) return {};
    try {
      if (typeof stored === "string" && stored.startsWith("enc:")) {
        const json = safeStorage.decryptString(Buffer.from(stored.slice(4), "base64"));
        return JSON.parse(json) || {};
      }
      if (typeof stored === "string" && stored.startsWith("plain:")) {
        return JSON.parse(stored.slice(6)) || {};
      }
      if (typeof stored === "object") return stored;
    } catch {
      return {};
    }
    return {};
  }

  function writeConfig(cfg) {
    const json = JSON.stringify(cfg || {});
    let stored;
    if (safeStorage.isEncryptionAvailable()) {
      stored = `enc:${safeStorage.encryptString(json).toString("base64")}`;
    } else {
      stored = `plain:${json}`;
    }
    db.setSetting(SETTING_KEY, stored);
  }

  function status() {
    const cfg = readConfig();
    const g = cfg.google || {};
    const n = cfg.notion || {};
    return {
      secure: safeStorage.isEncryptionAvailable(),
      google: {
        clientId: g.clientId || "",
        clientSecretSet: Boolean(g.clientSecret),
        connected: Boolean(g.refreshToken || g.accessToken),
      },
      notion: {
        tokenSet: Boolean(n.token),
        databaseId: n.databaseId || "",
        databaseName: n.databaseName || "",
        dateProperty: n.dateProperty || "",
      },
    };
  }

  function saveGoogle(args = {}) {
    const cfg = readConfig();
    cfg.google = cfg.google || {};
    if (typeof args.clientId === "string") cfg.google.clientId = args.clientId.trim();
    if (typeof args.clientSecret === "string" && args.clientSecret.trim()) {
      cfg.google.clientSecret = args.clientSecret.trim();
    }
    writeConfig(cfg);
    return status();
  }

  function disconnectGoogle() {
    const cfg = readConfig();
    if (cfg.google) {
      delete cfg.google.refreshToken;
      delete cfg.google.accessToken;
      delete cfg.google.expiry;
    }
    writeConfig(cfg);
    return status();
  }

  async function ensureGoogleToken(cfg, force = false) {
    const g = cfg.google || {};
    if (!g.clientId || !g.clientSecret) {
      throw new Error("Google のクライアントIDとシークレットを保存してください");
    }
    if (!force && g.accessToken && g.expiry && g.expiry > Date.now() + 60_000) {
      return g.accessToken;
    }
    if (!g.refreshToken) {
      throw new Error("Google カレンダーに接続してください（設定 → 予定・Notion）");
    }
    const body = new URLSearchParams({
      client_id: g.clientId,
      client_secret: g.clientSecret,
      refresh_token: g.refreshToken,
      grant_type: "refresh_token",
    });
    const res = await fetch(GOOGLE_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error_description || json.error || `Google 認証エラー (${res.status})`);
    }
    cfg.google = {
      ...g,
      accessToken: json.access_token || "",
      expiry: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    };
    writeConfig(cfg);
    return cfg.google.accessToken;
  }

  async function connectGoogle(args = {}) {
    saveGoogle(args);
    const cfg = readConfig();
    const g = cfg.google || {};
    if (!g.clientId || !g.clientSecret) {
      throw new Error("Google のクライアントIDとシークレットを保存してください");
    }
    if (activeGoogleServer) {
      try {
        activeGoogleServer.close();
      } catch {
        /* ignore */
      }
      activeGoogleServer = null;
    }
    const server = http.createServer();
    activeGoogleServer = server;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const state = crypto.randomBytes(16).toString("hex");
    const authUrl = new URL(GOOGLE_AUTH);
    authUrl.searchParams.set("client_id", g.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", GOOGLE_SCOPE);
    authUrl.searchParams.set("access_type", "offline");
    authUrl.searchParams.set("prompt", "consent");
    authUrl.searchParams.set("state", state);

    const codePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Google 認証がタイムアウトしました（3分以内にブラウザで承認してください）"));
      }, 180_000);
      server.on("request", (req, res) => {
        try {
          const u = new URL(req.url || "/", `http://127.0.0.1:${port}`);
          if (u.pathname !== "/callback") {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("not found");
            return;
          }
          const err = u.searchParams.get("error");
          const code = u.searchParams.get("code");
          const gotState = u.searchParams.get("state");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            "<!doctype html><meta charset=\"utf-8\"><title>AI File Studio</title>" +
              "<body style=\"font-family:system-ui,sans-serif;padding:32px;background:#111;color:#eee\">" +
              "<h2>Google カレンダーの連携</h2><p>この画面を閉じて AI File Studio に戻ってください。</p></body>",
          );
          clearTimeout(timer);
          if (err) reject(new Error(`Google の認証がキャンセルされました: ${err}`));
          else if (gotState !== state) reject(new Error("Google 認証の state が一致しません"));
          else if (!code) reject(new Error("Google 認証コードを取得できませんでした"));
          else resolve(code);
        } catch (e) {
          clearTimeout(timer);
          reject(e);
        }
      });
    });

    try {
      await shell.openExternal(authUrl.toString());
      const code = await codePromise;
      const body = new URLSearchParams({
        client_id: g.clientId,
        client_secret: g.clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      });
      const res = await fetch(GOOGLE_TOKEN, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error_description || json.error || `Google トークン取得エラー (${res.status})`);
      }
      const next = readConfig();
      next.google = {
        ...(next.google || {}),
        accessToken: json.access_token || "",
        expiry: Date.now() + (Number(json.expires_in) || 3600) * 1000,
        connectedAt: Date.now(),
      };
      if (json.refresh_token) next.google.refreshToken = json.refresh_token;
      writeConfig(next);
      return status();
    } finally {
      try {
        server.close();
      } catch {
        /* ignore */
      }
      if (activeGoogleServer === server) activeGoogleServer = null;
    }
  }

  async function googleEvents(timeMin, timeMax) {
    const cfg = readConfig();
    const g = cfg.google || {};
    if (!g.clientId || !g.clientSecret || !g.refreshToken) {
      return { ok: false, configured: false, error: "", events: [] };
    }
    let token = await ensureGoogleToken(cfg, false);
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "100",
    });
    let res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (res.status === 401) {
      token = await ensureGoogleToken(readConfig(), true);
      res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json?.error?.message || `Google カレンダー取得エラー (${res.status})`;
      if (res.status === 401) {
        disconnectGoogle();
        throw new Error("Google の認証が期限切れです。もう一度接続してください");
      }
      throw new Error(msg);
    }
    const events = (json.items || [])
      .map((it) => {
        const start = it.start?.dateTime || it.start?.date || "";
        const end = it.end?.dateTime || it.end?.date || "";
        if (!start) return null;
        return {
          id: `google:${it.id || start + it.summary}`,
          source: "google",
          title: it.summary || "（無題）",
          start,
          end,
          allDay: Boolean(it.start?.date && !it.start?.dateTime),
          location: it.location || "",
          url: it.htmlLink || "",
          description: it.description || "",
        };
      })
      .filter(Boolean);
    return { ok: true, configured: true, error: "", events };
  }

  async function notionFetch(token, pathname, init = {}) {
    const res = await fetch(`https://api.notion.com/v1${pathname}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json?.message || `Notion API エラー (${res.status})`;
      if (res.status === 401) throw new Error("Notion のトークンが無効です。設定 → 予定・Notionで確認してください");
      throw new Error(msg);
    }
    return json;
  }

  function saveNotion(args = {}) {
    const cfg = readConfig();
    cfg.notion = cfg.notion || {};
    if (typeof args.token === "string" && args.token.trim()) cfg.notion.token = args.token.trim();
    if (args.clearToken) delete cfg.notion.token;
    if (typeof args.databaseId === "string") {
      cfg.notion.databaseId = args.databaseId.trim();
      if (!args.databaseId.trim()) {
        cfg.notion.databaseName = "";
        cfg.notion.dateProperty = "";
      }
    }
    if (typeof args.databaseName === "string") cfg.notion.databaseName = args.databaseName;
    if (typeof args.dateProperty === "string") cfg.notion.dateProperty = args.dateProperty;
    writeConfig(cfg);
    return status();
  }

  async function notionDatabases(args = {}) {
    let cfg = readConfig();
    if (typeof args.token === "string" && args.token.trim()) {
      cfg.notion = { ...(cfg.notion || {}), token: args.token.trim() };
      writeConfig(cfg);
    }
    const token = cfg.notion?.token;
    if (!token) throw new Error("Notion のトークンを入力して保存してください");
    const json = await notionFetch(token, "/search", {
      method: "POST",
      body: JSON.stringify({
        filter: { value: "database", property: "object" },
        page_size: 100,
      }),
    });
    return (json.results || []).map((db) => {
      const title = textOf(db.title) || textOf(db.properties?.title) || "（無題のデータベース）";
      return { id: db.id, title, url: db.url || "" };
    });
  }

  async function notionEvents(timeMin, timeMax) {
    const cfg = readConfig();
    const n = cfg.notion || {};
    if (!n.token || !n.databaseId) {
      return { ok: false, configured: false, error: "", events: [] };
    }
    let propName = n.dateProperty || "";
    const query = async (withFilter) => {
      const body = { page_size: 100 };
      if (withFilter && propName) {
        body.filter = { property: propName, date: { on_or_after: timeMin.slice(0, 10) } };
        body.sorts = [{ property: propName, direction: "ascending" }];
      }
      return notionFetch(n.token, `/databases/${encodeURIComponent(n.databaseId)}/query`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    };
    let json;
    try {
      json = propName ? await query(true) : await query(false);
    } catch (err) {
      if (propName) {
        propName = "";
        json = await query(false);
      } else {
        throw err;
      }
    }
    const events = [];
    let detectedProp = propName;
    for (const page of json.results || []) {
      const props = page.properties || {};
      let dateProp = detectedProp ? props[detectedProp] : null;
      if (!dateProp || dateProp.type !== "date") {
        dateProp = Object.values(props).find((p) => p && p.type === "date") || null;
      }
      if (!dateProp) continue;
      if (!detectedProp) {
        const entry = Object.entries(props).find(([, p]) => p === dateProp);
        if (entry) detectedProp = entry[0];
      }
      const date = dateProp.date;
      if (!date?.start) continue;
      const titleProp = Object.values(props).find((p) => p && p.type === "title");
      const title = titleProp ? textOf(titleProp.title) : "（無題）";
      const event = {
        id: `notion:${page.id}`,
        source: "notion",
        title: title || "（無題）",
        start: date.start,
        end: date.end || date.start,
        allDay: !String(date.start).includes("T"),
        location: "",
        url: page.url || "",
        description: "",
      };
      const endMs = new Date(date.end || date.start).getTime();
      if (Number.isFinite(endMs) && endMs < new Date(timeMin).getTime()) continue;
      events.push(event);
    }
    if (detectedProp && detectedProp !== n.dateProperty) {
      const next = readConfig();
      next.notion = { ...(next.notion || {}), dateProperty: detectedProp };
      writeConfig(next);
    }
    events.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    return { ok: true, configured: true, error: "", events };
  }

  async function events(args = {}) {
    const timeMin = args.timeMin || new Date(Date.now() - 86_400_000).toISOString();
    const timeMax = args.timeMax || new Date(Date.now() + 60 * 86_400_000).toISOString();
    const sources = {
      google: { ok: false, configured: false, error: "" },
      notion: { ok: false, configured: false, error: "" },
    };
    let list = [];
    await Promise.all([
      googleEvents(timeMin, timeMax)
        .then((r) => {
          sources.google = { ok: r.ok, configured: r.configured, error: r.error };
          list = list.concat(r.events);
        })
        .catch((err) => {
          sources.google = { ok: false, configured: true, error: err?.message || String(err) };
        }),
      notionEvents(timeMin, timeMax)
        .then((r) => {
          sources.notion = { ok: r.ok, configured: r.configured, error: r.error };
          list = list.concat(r.events);
        })
        .catch((err) => {
          sources.notion = { ok: false, configured: true, error: err?.message || String(err) };
        }),
    ]);
    list.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    return { events: list, sources };
  }

  return {
    status,
    saveGoogle,
    connectGoogle,
    disconnectGoogle,
    events,
    saveNotion,
    notionDatabases,
  };
}
