// LLM provider layer. Everything speaks the OpenAI-compatible protocol, which is what
// Lemonade, Ollama, LM Studio and hosted APIs all expose. Capabilities are tracked per
// model so the UI can warn before sending images/audio somewhere that cannot read them.

import fsp from "node:fs/promises";
import path from "node:path";

export const PROVIDER_PRESETS = [
  {
    id: "lemonade",
    label: "Lemonade (Local)",
    endpoint: "http://127.0.0.1:13305/api/v1",
    local: true,
    requiresKey: false,
    hint: "AMD Lemonade Server。既定ポート 13305。モデル一覧から選択してください。",
    docs: "https://lemonade-server.ai/docs/api/openai/",
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    endpoint: "http://127.0.0.1:11434/v1",
    local: true,
    requiresKey: false,
    hint: "ollama serve を起動しておくと利用できます。",
  },
  {
    id: "lmstudio",
    label: "LM Studio (Local)",
    endpoint: "http://127.0.0.1:1234/v1",
    local: true,
    requiresKey: false,
    hint: "LM Studio のローカルサーバー（OpenAI互換）に接続します。",
  },
  {
    id: "openai",
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1",
    local: false,
    requiresKey: true,
    hint: "画像・音声も解析できます。データは外部へ送信されます。",
  },
  {
    id: "custom",
    label: "OpenAI互換API（任意）",
    endpoint: "",
    local: false,
    requiresKey: false,
    hint: "OpenRouter / Groq / vLLM / 自前サーバーなど、/v1/chat/completions を持つAPI。",
  },
];

export function presetFor(id) {
  return PROVIDER_PRESETS.find((p) => p.id === id) || PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
}

export function normalizeEndpoint(endpoint) {
  let base = String(endpoint || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  if (!/\/v\d+$/i.test(base)) base = `${base}/v1`;
  return base;
}

/** Model-name heuristics for capability detection, plus explicit user overrides. */
export function capabilitiesFor(model = "", overrides = {}) {
  const m = String(model).toLowerCase();
  const detected = {
    text: true,
    vision:
      /(^|[-_/])(vl|vision|llava|pixtral|minicpm-v|gemma3|gemma-?3|llama-?4|gpt-4o|gpt-4\.1|gpt-5|o3|o4|internvl|moondream|qwen2\.?5?-vl)/.test(m),
    audio: /whisper|audio|omni/.test(m),
    json: true,
    tools: !/embed|rerank/.test(m),
    embedding: /embed|bge|nomic|e5/.test(m),
  };
  return { ...detected, ...Object.fromEntries(Object.entries(overrides || {}).filter(([, v]) => v !== undefined)) };
}

export class ProviderError extends Error {
  constructor(message, { code = "PROVIDER_ERROR", status } = {}) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function humanizeHttpError(status, body) {
  const detail = (() => {
    try {
      const j = JSON.parse(body);
      return j.error?.message || j.message || j.error || "";
    } catch {
      return String(body || "").slice(0, 200);
    }
  })();
  const table = {
    400: "リクエストが不正です（モデル名やパラメータを確認してください）",
    401: "APIキーが正しくありません（設定 → AIプロバイダーで再登録してください）",
    403: "このAPIキーではアクセスが許可されていません",
    404: "エンドポイントまたはモデルが見つかりません（URLの /v1 までとモデル名を確認してください）",
    413: "送信データが大きすぎます",
    429: "リクエストが多すぎます。少し待ってから再試行してください",
    500: "AIサーバー内部エラー",
    502: "AIサーバーが応答しません（ゲートウェイエラー）",
    503: "AIサーバーが一時的に利用できません",
  };
  return `${table[status] || `AIリクエストに失敗しました (HTTP ${status})`}${detail ? ` — ${detail}` : ""}`;
}

export function extractJson(text) {
  if (!text) throw new ProviderError("AIの応答が空でした", { code: "EMPTY_RESPONSE" });
  const cleaned = String(text)
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    /* fall through to brace scan */
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch (err) {
      throw new ProviderError("AIのJSONを解釈できませんでした。もう一度実行してください。", { code: "BAD_JSON" });
    }
  }
  throw new ProviderError("AIがJSONを返しませんでした。モデルを変えて再試行してください。", { code: "BAD_JSON" });
}

export class OpenAICompatibleProvider {
  constructor(config, apiKey) {
    this.config = config;
    this.apiKey = apiKey || "";
    this.base = normalizeEndpoint(config.endpoint);
    this.capabilities = capabilitiesFor(config.model, config.capabilities);
  }

  get label() {
    return this.config.name || this.config.id;
  }

  get isLocal() {
    return Boolean(this.config.local);
  }

  url(sub) {
    if (!this.base) throw new ProviderError("APIエンドポイントが未設定です", { code: "NO_ENDPOINT" });
    return `${this.base}${sub}`;
  }

  headers() {
    const h = { "Content-Type": "application/json" };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  async fetchJson(url, init, timeoutMs = 120_000) {
    let res;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (err.name === "TimeoutError" || err.name === "AbortError") {
        throw new ProviderError(`AIがタイムアウトしました（${Math.round(timeoutMs / 1000)}秒）`, { code: "TIMEOUT" });
      }
      const local = /127\.0\.0\.1|localhost/.test(url);
      throw new ProviderError(
        local
          ? "ローカルAIサーバーに接続できません。Lemonade / Ollama / LM Studio が起動しているか確認してください。"
          : "AIサーバーに接続できません。ネットワーク接続とエンドポイントを確認してください。",
        { code: "CONNECTION" },
      );
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new ProviderError(humanizeHttpError(res.status, body), { code: "HTTP", status: res.status });
    }
    try {
      return await res.json();
    } catch {
      throw new ProviderError("AIの応答をJSONとして読み取れませんでした", { code: "BAD_RESPONSE" });
    }
  }

  /**
   * Lemonade reports each model's real token window in /models. Planning a whole
   * folder needs it: a 2048-token model must be chunked, a 131k-token one need not.
   */
  async modelInfo() {
    if (this._modelInfo !== undefined) return this._modelInfo;
    this._modelInfo = null;
    try {
      const data = await this.fetchJson(this.url("/models"), { method: "GET", headers: this.headers() }, 20_000);
      const list = data.data || data.models || [];
      const hit = list.find(
        (m) => typeof m !== "string" && (m.id === this.config.model || m.name === this.config.model),
      );
      if (hit) {
        const ctx = Number(hit.context_length || hit.context_window || hit.max_context_window || 0);
        this._modelInfo = { contextLength: ctx > 0 ? ctx : null, recipe: hit.recipe || null };
      }
    } catch {
      /* model metadata is optional; callers fall back to a safe default */
    }
    return this._modelInfo;
  }

  async contextWindow() {
    const explicit = Number(this.config.contextWindow || 0);
    if (explicit > 0) return explicit;
    const info = await this.modelInfo();
    return info?.contextLength || 8192;
  }

  async listModels() {
    const data = await this.fetchJson(this.url("/models"), { method: "GET", headers: this.headers() }, 20_000);
    const models = (data.data || data.models || []).map((m) => (typeof m === "string" ? m : m.id || m.name));
    return models.filter(Boolean);
  }

  /**
   * Lemonade keeps a single LLM resident and answers 404 "No model loaded" when its
   * auto-load was skipped or rejected. Explicitly load the configured model, then retry.
   */
  async ensureModelLoaded() {
    const origin = this.base.replace(/\/api\/v\d+$|\/v\d+$/i, "");
    await this.fetchJson(
      `${origin}/api/v1/load`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ model_name: this.config.model, pinned: true }),
      },
      300_000,
    );
    return true;
  }

  async chat({ messages, tools, json = false, temperature, maxTokens, timeoutMs }) {
    const body = {
      model: this.config.model,
      messages,
      stream: false,
      temperature: temperature ?? this.config.temperature ?? 0.2,
      max_tokens: maxTokens ?? this.config.maxTokens ?? 2048,
    };
    if (tools?.length) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    if (json) body.response_format = { type: "json_object" };
    const send = () =>
      this.fetchJson(
        this.url("/chat/completions"),
        { method: "POST", headers: this.headers(), body: JSON.stringify(body) },
        timeoutMs,
      );
    let data;
    try {
      data = await send();
    } catch (err) {
      const notLoaded = /no model loaded/i.test(err?.message || "");
      // Local NPU/GPU backends answer 500 "Inference failed" when their resident
      // process went stale (driver hiccup, aborted run, model reload). Reloading
      // the model and retrying once recovers instead of failing the whole chat.
      const transient = this.isLocal && Number(err?.status) >= 500 && Number(err?.status) <= 504;
      if (!notLoaded && !transient) throw err;
      try {
        await this.ensureModelLoaded();
      } catch {
        /* servers without a /load route (Ollama, LM Studio) just get the retry */
      }
      if (transient) await new Promise((r) => setTimeout(r, 800));
      try {
        data = await send();
      } catch (retryErr) {
        if (transient) {
          throw new ProviderError(
            `${retryErr.message}。モデルを再読み込みしても回復しませんでした。AIサーバー（Lemonade / Ollama / LM Studio）を再起動するか、設定で別のモデルを選んでください。`,
            { code: retryErr.code, status: retryErr.status },
          );
        }
        throw retryErr;
      }
    }
    const msg = data.choices?.[0]?.message || {};
    return {
      content: typeof msg.content === "string" ? msg.content : jsonContentToString(msg.content),
      reasoning: typeof msg.reasoning_content === "string" ? msg.reasoning_content : "",
      toolCalls: msg.tool_calls || [],
      finishReason: data.choices?.[0]?.finish_reason,
      usage: data.usage || null,
      model: data.model || this.config.model,
    };
  }

  async embed(input) {
    const data = await this.fetchJson(this.url("/embeddings"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ model: this.config.embeddingModel || this.config.model, input }),
    });
    return (data.data || []).map((d) => d.embedding);
  }

  /** Audio transcription through the OpenAI-compatible /audio/transcriptions route. */
  async transcribe(filePath, { language } = {}) {
    const model = this.config.audioModel || this.config.model;
    if (!model) throw new ProviderError("文字起こしモデルが未設定です", { code: "NO_MODEL" });
    const buf = await fsp.readFile(filePath);
    if (buf.byteLength > 100 * 1024 * 1024) {
      throw new ProviderError("音声ファイルが大きすぎます（100MBまで）", { code: "TOO_LARGE" });
    }
    const form = new FormData();
    form.append("file", new Blob([buf]), path.basename(filePath));
    form.append("model", model);
    if (language) form.append("language", language);
    let res;
    try {
      res = await fetch(this.url("/audio/transcriptions"), {
        method: "POST",
        headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
        body: form,
        signal: AbortSignal.timeout(180_000),
      });
    } catch {
      throw new ProviderError("音声の文字起こしに接続できませんでした", { code: "CONNECTION" });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new ProviderError(humanizeHttpError(res.status, body), { code: "HTTP", status: res.status });
    }
    const data = await res.json().catch(() => ({}));
    return { text: data.text || "", model, segments: data.segments || null };
  }

  async test() {
    const started = Date.now();
    const models = await this.listModels();
    // A model list alone does not prove inference works (Lemonade reports downloaded
    // models that are not resident), so run one tiny completion as well.
    let inference = { ok: false, latencyMs: 0, error: null, text: "" };
    if (this.config.model) {
      const t = Date.now();
      try {
        const res = await this.chat({
          messages: [{ role: "user", content: "Reply with the single word: OK" }],
          temperature: 0,
          maxTokens: 16,
          timeoutMs: 120_000,
        });
        inference = { ok: Boolean(res.content), latencyMs: Date.now() - t, error: null, text: res.content.slice(0, 80) };
      } catch (err) {
        inference = { ok: false, latencyMs: Date.now() - t, error: err.message, text: "" };
      }
    }
    return {
      ok: true,
      latencyMs: Date.now() - started,
      models,
      inference,
      capabilities: capabilitiesFor(this.config.model),
      local: this.isLocal,
    };
  }
}

function jsonContentToString(content) {
  if (Array.isArray(content)) return content.map((c) => c.text || "").join("");
  return content ? String(content) : "";
}

export function imagePart(dataUrl) {
  return { type: "image_url", image_url: { url: dataUrl } };
}

export function audioPart(base64, format = "wav") {
  return { type: "input_audio", input_audio: { data: base64, format } };
}
