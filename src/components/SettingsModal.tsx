import { useEffect, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { LanStatus, ProviderCapabilities, ProviderConfig } from "../lib/types";
import { Icon } from "./icons";
import { isDesktop } from "../lib/bridge";
import { formatBytes, formatNumber } from "../lib/format";
import { IntegrationsSettings } from "./IntegrationsSettings";

type Tab = "ai" | "general" | "folders" | "data" | "ios" | "integrations";

const CAPABILITY_LABELS: { key: keyof ProviderCapabilities; label: string; hint: string }[] = [
  { key: "text", label: "テキスト", hint: "チャット・分類・整理案" },
  { key: "vision", label: "画像", hint: "スクリーンショットや写真の内容解析" },
  { key: "audio", label: "音声", hint: "音声の内容解析（対応モデルのみ）" },
  { key: "json", label: "JSON出力", hint: "構造化された整理案の生成" },
  { key: "tools", label: "ツール呼び出し", hint: "ファイル一覧・検索の実行" },
];

export function SettingsModal() {
  const modal = useStudio((s) => s.modal);
  const providers = useStudio((s) => s.providers);
  const presets = useStudio((s) => s.presets);
  const settings = useStudio((s) => s.settings);
  const boot = useStudio((s) => s.boot);
  const [tab, setTab] = useState<Tab>("ai");
  const [draft, setDraft] = useState<ProviderConfig | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [presetPick, setPresetPick] = useState("lemonade");
  const [thumbStats, setThumbStats] = useState<{ count: number; bytes: number; dir?: string } | null>(null);
  const [lan, setLan] = useState<LanStatus | null>(null);
  const [lanPort, setLanPort] = useState("47831");

  useEffect(() => {
    if (modal !== "settings") return;
    const active = providers.find((p) => p.id === settings.providerOrder[0]) || providers[0] || null;
    setDraft(active ? { ...active } : null);
    setApiKey("");
    setTest(null);
    setModels([]);
    const wanted = useStudio.getState().settingsTab as Tab;
    if (wanted && ["ai", "general", "folders", "ios", "integrations", "data"].includes(wanted)) setTab(wanted);
    setThumbStats(boot?.thumbStats || null);
    void useStudio
      .getState()
      .api?.thumbStats()
      .then((s) => setThumbStats(s))
      .catch(() => {});
    void useStudio
      .getState()
      .api?.lanStatus()
      .then((s) => {
        setLan(s);
        setLanPort(String(s.port));
      })
      .catch(() => {});
  }, [modal, providers, settings.providerOrder]);

  if (modal !== "settings") return null;

  const close = () => useStudio.getState().setModal(null);

  const patchDraft = (patch: Partial<ProviderConfig>) => {
    if (!draft) return;
    setDraft({ ...draft, ...patch });
  };

  const saveProvider = async () => {
    if (!draft) return;
    const api = useStudio.getState().api!;
    setBusy("save");
    try {
      const list = await api.saveProvider(draft, apiKey || undefined);
      useStudio.setState({ providers: list });
      const saved = list.find((p) => p.id === draft.id);
      setDraft(saved ? { ...saved } : draft);
      setApiKey("");
      useStudio.getState().toast("AIプロバイダー設定を保存しました", "success");
      if (!settings.providerOrder.length && saved) {
        await useStudio.getState().patchSettings({ providerOrder: [saved.id] });
      }
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    if (!draft) return;
    const api = useStudio.getState().api!;
    setBusy("test");
    setTest(null);
    try {
      await saveProvider();
      const res = await api.testProvider(draft.id);
      setModels(res.models || []);
      const inference = res.inference;
      setTest({
        ok: inference ? inference.ok : true,
        message: inference
          ? inference.ok
            ? `接続OK · モデル一覧 ${res.latencyMs}ms · 推論 ${inference.latencyMs}ms（${draft.model}）· モデル${res.models.length}件`
            : `モデル一覧は取得できましたが推論に失敗しました: ${inference.error}`
          : `接続OK · ${res.latencyMs}ms · モデル ${res.models.length}件`,
      });
    } catch (err) {
      setTest({ ok: false, message: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const applyLan = async (patch: { enabled?: boolean; port?: number }) => {
    const api = useStudio.getState().api!;
    setBusy("lan");
    try {
      const next = await api.setLan(patch);
      setLan(next);
      setLanPort(String(next.port));
      if (next.error) useStudio.getState().toast(next.error, "error");
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const rotateLanToken = async () => {
    if (!window.confirm("トークンを再生成しますか？\niPhone側の設定も新しいトークンに変更する必要があります。")) return;
    const api = useStudio.getState().api!;
    setBusy("lan");
    try {
      const next = await api.rotateLanToken();
      setLan(next);
      useStudio.getState().toast("トークンを再生成しました", "success");
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const changeCacheDir = async () => {
    const api = useStudio.getState().api!;
    const picked = await api.pickFolder("サムネイルキャッシュの保存先", false);
    if (!picked.length) return;
    setBusy("cache");
    try {
      const next = await api.setThumbDir(picked[0]);
      setThumbStats(next);
      useStudio
        .getState()
        .toast(
          `キャッシュを移動しました（${formatNumber(next.count)}件 · ${formatBytes(next.bytes)}）`,
          "success",
        );
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const clearCache = async () => {
    if (!window.confirm("サムネイルキャッシュを削除しますか？（ファイル本体は削除されません）")) return;
    setBusy("cache");
    try {
      const stats = await useStudio.getState().api!.clearThumbs();
      setThumbStats(stats);
      useStudio.getState().toast(`サムネイルキャッシュを削除しました（${formatNumber(stats.count)}件）`, "success");
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const loadModels = async () => {
    if (!draft) return;
    const api = useStudio.getState().api!;
    setBusy("models");
    try {
      await saveProvider();
      setModels(await api.providerModels(draft.id));
      useStudio.getState().toast("モデル一覧を取得しました", "success");
    } catch (err) {
      useStudio.getState().toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal wide">
        <div className="modal-head">
          <h2>
            <Icon name="settings" size={16} /> 設定
          </h2>
          <button className="modal-close" onClick={close} aria-label="設定を閉じる">
            <Icon name="x" size={14} />
          </button>
        </div>

        <div className="tabs">
          {(
            [
              ["ai", "AIプロバイダー"],
              ["general", "表示・動作"],
              ["folders", "操作を許可するフォルダ"],
              ["data", "データとインデックス"],
              ["ios", "iOSアプリ"],
              ["integrations", "予定・Notion"],
            ] as [Tab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              className={`tab ${tab === key ? "active" : ""}`}
              onClick={() => {
                setTab(key);
                useStudio.setState({ settingsTab: key });
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="modal-body">
          {tab === "ai" ? (
            <div className="settings-ai">
              <div className="provider-list">
                {providers.map((p) => (
                  <button
                    key={p.id}
                    className={`provider-card ${draft?.id === p.id ? "active" : ""}`}
                    onClick={() => {
                      setDraft({ ...p });
                      setApiKey("");
                      setTest(null);
                      setModels([]);
                    }}
                  >
                    <div className="provider-card-head">
                      <span className={`dot ${p.local ? "local" : "remote"}`} />
                      <strong>{p.name}</strong>
                      {settings.providerOrder[0] === p.id ? <span className="pill subtle">プライマリ</span> : null}
                    </div>
                    <div className="provider-card-sub">{p.model || "モデル未設定"}</div>
                    <div className="provider-card-sub mono small">{p.endpoint || "エンドポイント未設定"}</div>
                    <div className="provider-badges">
                      {p.capabilities?.vision ? <span className="badge soft">画像</span> : null}
                      {p.capabilities?.audio ? <span className="badge soft">音声</span> : null}
                      {p.hasKey ? <span className="badge soft">鍵 保存済</span> : null}
                      {p.local ? <span className="badge soft">ローカル</span> : <span className="badge soft warn">外部送信</span>}
                    </div>
                  </button>
                ))}

                <div className="add-provider">
                  <select value={presetPick} onChange={(e) => setPresetPick(e.target.value)}>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn ghost small"
                    onClick={() => {
                      void useStudio.getState().addProvider(presetPick);
                    }}
                  >
                    <Icon name="plus" size={13} /> 追加
                  </button>
                </div>
                <p className="muted tiny">
                  Lemonade は <code>localhost:13305/api/v1</code>、Ollama は <code>localhost:11434/v1</code>、LM Studio は{" "}
                  <code>localhost:1234/v1</code> が既定です。ローカルLLMはAPIキー不要です。
                </p>
              </div>

              {draft ? (
                <div className="provider-form">
                  <label className="field">
                    <span>表示名</span>
                    <input value={draft.name} onChange={(e) => patchDraft({ name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>API Endpoint</span>
                    <input
                      value={draft.endpoint}
                      placeholder="http://127.0.0.1:13305/api/v1"
                      onChange={(e) => patchDraft({ endpoint: e.target.value })}
                    />
                  </label>
                  <div className="field-row">
                    <label className="field">
                      <span>API Key {draft.requiresKey ? "（必須）" : "（任意）"}</span>
                      <input
                        type="password"
                        value={apiKey}
                        placeholder={draft.hasKey ? "•••••••• 保存済み（再入力で更新）" : "sk-…"}
                        onChange={(e) => setApiKey(e.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <label className="field">
                      <span>モデル</span>
                      <div className="inline">
                        <input
                          value={draft.model}
                          placeholder="モデル名"
                          onChange={(e) => patchDraft({ model: e.target.value, capabilities: undefined })}
                          list={`models-${draft.id}`}
                        />
                        <datalist id={`models-${draft.id}`}>
                          {models.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                        <button
                          className="btn ghost small"
                          title="モデル一覧を取得"
                          aria-label="モデル一覧を取得"
                          onClick={() => void loadModels()}
                          disabled={busy !== null}
                        >
                          {busy === "models" ? <span className="spinner tiny" /> : <Icon name="refresh" size={13} />}
                        </button>
                      </div>
                    </label>
                  </div>
                  <div className="field-row">
                    <label className="field">
                      <span>Temperature: {draft.temperature ?? 0.2}</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={draft.temperature ?? 0.2}
                        onChange={(e) => patchDraft({ temperature: Number(e.target.value) })}
                      />
                    </label>
                    <label className="field">
                      <span>最大トークン数</span>
                      <input
                        type="number"
                        min={256}
                        max={32768}
                        step={256}
                        value={draft.maxTokens ?? 2048}
                        onChange={(e) => patchDraft({ maxTokens: Number(e.target.value) })}
                      />
                    </label>
                  </div>

                  <div className="field">
                    <span>対応機能（モデルの能力）</span>
                    <div className="cap-grid">
                      {CAPABILITY_LABELS.map((c) => (
                        <label key={c.key} className="cap-item" title={c.hint}>
                          <input
                            type="checkbox"
                            checked={Boolean(draft.capabilities?.[c.key])}
                            onChange={(e) =>
                              patchDraft({
                                capabilities: {
                                  text: true,
                                  vision: false,
                                  audio: false,
                                  json: true,
                                  tools: true,
                                  ...draft.capabilities,
                                  [c.key]: e.target.checked,
                                } as ProviderCapabilities,
                              })
                            }
                          />
                          <span>{c.label}</span>
                        </label>
                      ))}
                    </div>
                    <p className="muted tiny">
                      モデル名から自動判定した値です。実際の能力に合わせて調整してください。非対応の機能はAI解析で使用されません。
                    </p>
                  </div>

                  {draft.capabilities?.audio ? (
                    <label className="field">
                      <span>文字起こしモデル（任意・/audio/transcriptions）</span>
                      <input
                        value={draft.audioModel || ""}
                        placeholder="例: Whisper-Large-v3-Turbo"
                        onChange={(e) => patchDraft({ audioModel: e.target.value })}
                      />
                      <span className="muted tiny">
                        設定すると音声ファイルの内容を文字起こしして解析します。未設定の場合はファイル名とメタデータのみで推定します。
                      </span>
                    </label>
                  ) : null}

                  <div className="field-row">
                    <label className="check inline">
                      <input
                        type="checkbox"
                        checked={draft.local}
                        onChange={(e) => patchDraft({ local: e.target.checked })}
                      />
                      <span>このプロバイダーはローカル（データを外部送信しない）</span>
                    </label>
                  </div>

                  <div className="form-actions">
                    <button className="btn primary small" onClick={() => void saveProvider()} disabled={busy !== null}>
                      {busy === "save" ? <span className="spinner tiny" /> : <Icon name="check" size={13} />} 保存
                    </button>
                    <button className="btn ghost small" onClick={() => void runTest()} disabled={busy !== null}>
                      {busy === "test" ? <span className="spinner tiny" /> : <Icon name="wifi" size={13} />} 接続テスト
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() =>
                        void useStudio
                          .getState()
                          .patchSettings({ providerOrder: [draft.id, ...settings.providerOrder.filter((id) => id !== draft.id)] })
                      }
                    >
                      プライマリに設定
                    </button>
                    <button
                      className="btn ghost small danger"
                      onClick={() => {
                        if (!window.confirm(`「${draft.name}」を削除しますか？`)) return;
                        void useStudio.getState().api?.deleteProvider(draft.id).then((list) => {
                          useStudio.setState({ providers: list });
                          setDraft(list[0] || null);
                        });
                      }}
                    >
                      削除
                    </button>
                  </div>
                  {test ? <div className={`test-result ${test.ok ? "ok" : "ng"}`}>{test.message}</div> : null}
                  <p className="muted tiny">
                    <Icon name="shield" size={11} /> APIキーはOSの暗号化ストレージ（Windows DPAPI）で保存され、平文ファイルには書き込まれません。
                    {boot?.credentialStorage === "unavailable" ? "（この環境では暗号化が利用できません）" : ""}
                  </p>
                </div>
              ) : (
                <div className="settings-empty">
                  <p>AIプロバイダーが未設定です。Lemonade などのローカルLLMを追加すると、AI整理・解析・自然言語検索が使えます。</p>
                  <p className="muted small">AIなしでもファイル閲覧・コピー・移動・検索はすべて使えます。</p>
                </div>
              )}
            </div>
          ) : null}

          {tab === "general" ? (
            <div className="settings-form">
              <div className="setting-version">
                <div>
                  <span className="muted small">バージョン</span>
                  <span className="mono">{boot?.version ?? "—"}</span>
                </div>
                <div className="inline">
                  <button className="btn ghost small" onClick={() => useStudio.getState().setModal("changelog")}>
                    <Icon name="info" size={13} /> 更新履歴
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={async () => {
                      const api = useStudio.getState().api;
                      if (!api) return;
                      try {
                        const res = await api.checkUpdate();
                        if (res.status === "dev") useStudio.getState().toast(res.message || "開発モードです", "info");
                        else if (res.status === "error") useStudio.getState().toast(res.message || "更新チェックに失敗しました", "error");
                        else if (res.isUpdateAvailable && res.version)
                          useStudio.getState().toast(`更新 ${res.version} が利用可能です`, "info");
                        else if (res.version)
                          useStudio.getState().toast("最新バージョンです", "info");
                        else useStudio.getState().toast("更新情報を取得できませんでした", "error");
                      } catch (err) {
                        useStudio.getState().toast((err as Error).message, "error");
                      }
                    }}
                  >
                    <Icon name="refresh" size={13} /> 更新を確認
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={async () => {
                      const api = useStudio.getState().api;
                      if (!api) return;
                      const upd = useStudio.getState().updateProgress;
                      if (upd?.status !== "downloaded") {
                        useStudio.getState().toast("適用できる更新がありません。先に「更新を確認」を実行してください", "info");
                        return;
                      }
                      try {
                        await api.installUpdate();
                      } catch (err) {
                        useStudio.getState().toast((err as Error).message || "更新の適用に失敗しました", "error");
                      }
                    }}
                  >
                    更新を適用
                  </button>
                </div>
              </div>
              <div className="inline" style={{ marginTop: 6 }}>
                <a className="btn ghost small" href="https://x.com/n_ekona" target="_blank" rel="noreferrer">
                  X: @n_ekona
                </a>
                <a className="btn ghost small" href="https://github.com/n-ekona" target="_blank" rel="noreferrer">
                  GitHub: n-ekona
                </a>
              </div>
              <div className="setting-version">
                <div>
                  <span className="muted small">Rust版（試験）</span>
                  <span className="muted tiny" style={{ display: "block" }}>
                    Rust 製の軽量ネイティブ版を試せます。まだ一部の機能のみで、この Electron 版は閉じません。
                  </span>
                </div>
                <div className="inline">
                  <button
                    className="btn ghost small"
                    onClick={async () => {
                      const api = useStudio.getState().api;
                      if (!api) return;
                      try {
                        const res = await api.launchRustApp();
                        if (res.ok) useStudio.getState().toast("Rust版を起動しました", "success");
                        else useStudio.getState().toast(res.message || "Rust版を起動できませんでした", "error");
                      } catch (err) {
                        useStudio.getState().toast((err as Error).message, "error");
                      }
                    }}
                  >
                    Rust版を起動
                  </button>
                </div>
              </div>
              <label className="field">
                <span>テーマ</span>
                <select
                  value={settings.theme}
                  onChange={(e) => void useStudio.getState().patchSettings({ theme: e.target.value as "dark" | "light" | "glass" })}
                >
                  <option value="dark">ダーク（標準）</option>
                  <option value="light">ライト</option>
                  <option value="glass">リキッドグラス</option>
                </select>
              </label>
              <div className="field glass-tuning">
                <span>リキッドグラスの調整</span>
                <label className="field">
                  <span title="背景（デスクトップの壁紙）のぼかしの強さを変えます。">
                    ぼかし（にじみ）: {settings.glassBlur ?? 36}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={80}
                    step={2}
                    value={settings.glassBlur ?? 36}
                    onChange={(e) => void useStudio.getState().patchSettings({ glassBlur: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>明るさ: {settings.glassBrightness ?? 90}%</span>
                  <input
                    type="range"
                    min={60}
                    max={130}
                    step={2}
                    value={settings.glassBrightness ?? 90}
                    onChange={(e) => void useStudio.getState().patchSettings({ glassBrightness: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span title="100% でガラスの膜を消し、背景の壁紙をそのまま見せます。">
                    背景の透明度: {settings.glassClear ?? 0}%
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={settings.glassClear ?? 0}
                    onChange={(e) => void useStudio.getState().patchSettings({ glassClear: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>光沢: {settings.glassShine ?? 34}%</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={settings.glassShine ?? 34}
                    onChange={(e) => void useStudio.getState().patchSettings({ glassShine: Number(e.target.value) })}
                  />
                </label>
                <div className="inline">
                  <button
                    className="btn ghost small"
                    onClick={() =>
                      void useStudio.getState().patchSettings({ glassBlur: 36, glassBrightness: 90, glassShine: 34, glassClear: 0 })
                    }
                  >
                    標準に戻す
                  </button>
                  <span className="muted tiny">テーマ「リキッドグラス」で反映されます。</span>
                </div>
              </div>
              <label className="field">
                <span>サムネイルサイズ: {settings.thumbSize}px</span>
                <input
                  type="range"
                  min={96}
                  max={360}
                  step={8}
                  value={settings.thumbSize}
                  onChange={(e) => void useStudio.getState().patchSettings({ thumbSize: Number(e.target.value) })}
                />
                <span className="muted tiny">変更するとファイル一覧にすぐ反映されます（プレビュー）。</span>
              </label>
              <label className="field">
                <span>
                  リスト・詳細表示の1行の幅: {settings.listRowWidth ? `${settings.listRowWidth}px` : "全幅"}
                </span>
                <input
                  type="range"
                  min={0}
                  max={1500}
                  step={25}
                  value={settings.listRowWidth ?? 0}
                  onChange={(e) => void useStudio.getState().patchSettings({ listRowWidth: Number(e.target.value) })}
                />
                <span className="muted tiny">変更するとファイル一覧にすぐ反映されます。0 で全幅です。</span>
              </label>
              <label className="field">
                <span>既定の並び順</span>
                <select value={settings.sort} onChange={(e) => void useStudio.getState().patchSettings({ sort: e.target.value })}>
                  <option value="name">名前</option>
                  <option value="date">更新日時</option>
                  <option value="size">サイズ</option>
                  <option value="kind">種類</option>
                </select>
              </label>
              <label className="field">
                <span>既定の並び順の向き</span>
                <select value={settings.order} onChange={(e) => void useStudio.getState().patchSettings({ order: e.target.value as "asc" | "desc" })}>
                  <option value="asc">昇順</option>
                  <option value="desc">降順</option>
                </select>
              </label>
              <label className="field">
                <span>インデックス最大ファイル数</span>
                <input
                  type="number"
                  min={10000}
                  max={1000000}
                  step={10000}
                  value={settings.scanLimit}
                  onChange={(e) => void useStudio.getState().patchSettings({ scanLimit: Number(e.target.value) })}
                />
                <span className="muted tiny">大容量フォルダのインデックス作成時に上限として使用します。</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.autoIndex}
                  onChange={(e) => void useStudio.getState().patchSettings({ autoIndex: e.target.checked })}
                />
                <span>起動後にワークスペースのインデックスを自動更新</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.showHidden}
                  onChange={(e) => void useStudio.getState().patchSettings({ showHidden: e.target.checked })}
                />
                <span>隠しファイルを表示</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.notifications !== false}
                  onChange={(e) => {
                    void useStudio.getState().patchSettings({ notifications: e.target.checked });
                    if (e.target.checked) useStudio.getState().notifyDesktop("通知をオンにしました", "圧縮完了・アップデート・アプリ起動をお知らせします");
                  }}
                />
                <span>デスクトップ通知を表示（圧縮完了・アップデート・アプリ起動・失敗など）</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.openNotifications !== false}
                  disabled={settings.notifications === false}
                  onChange={(e) =>
                    void useStudio.getState().patchSettings({ openNotifications: e.target.checked })
                  }
                />
                <span>何を開いたかの通知を表示（アプリを起動したときにお知らせします）</span>
              </label>
            </div>
          ) : null}

          {tab === "folders" ? (
            <div className="settings-form">
              <p className="muted small">
                AIがファイルを操作できるフォルダを指定します。ワークスペースに登録したフォルダは自動的に許可されます。この一覧の外への移動・作成はAIからも拒否されます。
              </p>
              <div className="root-list">
                {settings.allowedRoots.map((r) => (
                  <div key={r} className="root-row">
                    <Icon name="folder" size={13} />
                    <span className="mono">{r}</span>
                    <button
                      className="icon-btn tiny"
                      onClick={() =>
                        void useStudio.getState().patchSettings({ allowedRoots: settings.allowedRoots.filter((x) => x !== r) })
                      }
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </div>
                ))}
                {!settings.allowedRoots.length ? <p className="muted small">許可フォルダはまだありません。</p> : null}
              </div>
              <div className="inline">
                <button
                  className="btn ghost small"
                  onClick={async () => {
                    if (!isDesktop) {
                      useStudio.getState().toast("フォルダ選択はデスクトップ版で利用できます", "info");
                      return;
                    }
                    const api = useStudio.getState().api!;
                    const picked = await api.pickFolder("AI操作を許可するフォルダ", true);
                    if (picked.length) {
                      await useStudio
                        .getState()
                        .patchSettings({ allowedRoots: [...new Set([...settings.allowedRoots, ...picked])] });
                    }
                  }}
                >
                  <Icon name="plus" size={13} /> フォルダを追加
                </button>
                <span className="muted tiny">ワークスペース: {useStudio.getState().workspaces.length}件</span>
              </div>
            </div>
          ) : null}

          {tab === "ios" ? (
            <div className="settings-form">
              <p className="muted small">
                同じWi-Fi内のiPhone/iPadから、このPCのファイルを閲覧・AI検索・AI整理できます。LAN
                APIはトークンで保護され、操作できるのは「操作を許可するフォルダ」だけです。PC側でアプリを起動しておく必要があります。
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={Boolean(lan?.enabled)}
                  onChange={(e) => void applyLan({ enabled: e.target.checked })}
                  disabled={busy !== null}
                />
                <span>iOSアプリ用のLAN APIを有効にする</span>
              </label>
              <div className="inline">
                <label className="field" style={{ flex: 1 }}>
                  <span>ポート</span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={lanPort}
                    onChange={(e) => setLanPort(e.target.value)}
                  />
                </label>
                <button
                  className="btn ghost small"
                  onClick={() => void applyLan({ port: Number(lanPort) })}
                  disabled={busy !== null}
                >
                  ポートを保存
                </button>
              </div>
              <div className="field">
                <span>接続先URL（iPhoneの「サーバーURL」に入力）</span>
                {lan?.urls.length ? (
                  lan.urls.map((u) => (
                    <div key={u} className="mono small">
                      {u}
                    </div>
                  ))
                ) : (
                  <div className="muted small">有効にすると表示されます（PCのIPv4アドレス）。</div>
                )}
              </div>
              <div className="field">
                <span>トークン</span>
                <div className="inline">
                  <input readOnly value={lan?.token || ""} className="mono" placeholder="有効にすると生成されます" />
                  <button
                    className="btn ghost small"
                    onClick={() => lan?.token && void useStudio.getState().api!.copyText(lan.token)}
                    disabled={!lan?.token}
                  >
                    コピー
                  </button>
                  <button className="btn ghost small" onClick={() => void rotateLanToken()} disabled={busy !== null || !lan?.token}>
                    再生成
                  </button>
                </div>
                <span className="muted tiny">
                  トークンを知っている端末だけが接続できます。他の人に見せないでください。
                </span>
              </div>
              {lan?.error ? <div className="test-result ng">{lan.error}</div> : null}
              {lan?.enabled && lan && !lan.running && !lan.error ? (
                <div className="test-result ng">サーバーが起動していません。ポートの競合を確認してください。</div>
              ) : null}
              {lan?.running ? (
                <div className="test-result ok">LAN API 稼働中（ポート {lan.port}）</div>
              ) : null}
              <div className="notice">
                <Icon name="shield" size={13} />
                <div>
                  <strong>初回接続時</strong>
                  <p className="small muted">
                    Windowsファイアウォールの確認が出たら「プライベートネットワーク」で許可してください。iPhoneとPCは同じWi-Fiに接続し、iOSアプリの設定に上のURLとトークンを入力します。
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {tab === "integrations" ? <IntegrationsSettings /> : null}

          {tab === "data" ? (
            <div className="settings-form">
              <div className="kv-grid">
                <div>
                  <span className="muted small">データ保存先</span>
                  <div className="mono small">{boot?.dataDir}</div>
                </div>
                <div>
                  <span className="muted small">サムネイルキャッシュ</span>
                  <div className="small">
                    {formatNumber(thumbStats?.count || 0)}件 · {formatBytes(thumbStats?.bytes || 0)}
                  </div>
                  <div className="mono tiny">{thumbStats?.dir || "—"}</div>
                </div>
                <div>
                  <span className="muted small">インデックス済み</span>
                  <div className="small">
                    {formatNumber((boot?.scanStates || []).reduce((a, s) => a + (s.files || 0), 0))} ファイル
                  </div>
                </div>
                <div>
                  <span className="muted small">認証情報ストレージ</span>
                  <div className="small">
                    {boot?.credentialStorage === "dpapi" ? "Windows DPAPI（暗号化）" : "利用不可（キーは保存されません）"}
                  </div>
                </div>
              </div>
              <div className="form-actions">
                <button className="btn ghost small" onClick={() => void useStudio.getState().scanIndex()}>
                  <Icon name="scan" size={13} /> インデックスを更新
                </button>
                <button className="btn ghost small" onClick={() => void changeCacheDir()} disabled={busy !== null}>
                  <Icon name="folder" size={13} /> キャッシュの保存先を変更
                </button>
                <button className="btn ghost small" onClick={() => void clearCache()} disabled={busy !== null}>
                  キャッシュを削除
                </button>
                <button className="btn ghost small" onClick={() => void useStudio.getState().api?.openThumbDir()}>
                  <Icon name="folder" size={13} /> キャッシュを開く
                </button>
                <button className="btn ghost small" onClick={() => void useStudio.getState().api?.openLogsDir()}>
                  <Icon name="folder" size={13} /> ログフォルダを開く
                </button>
                <button className="btn ghost small" onClick={() => void useStudio.getState().api?.openDataDir()}>
                  <Icon name="folder" size={13} /> データフォルダを開く
                </button>
              </div>
              <div className="notice">
                <Icon name="shield" size={13} />
                <div>
                  <strong>プライバシー</strong>
                  <p className="small muted">
                    ファイルブラウザ・検索・インデックスは完全にローカルで動作します。データが外部へ送信されるのは、外部APIのAIプロバイダーを
                    選択してAI機能を実行したときだけです。ローカルLLM（Lemonade / Ollama / LM Studio）では送信されません。
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div className="modal-foot">
          <span className="muted tiny">Ekona v{boot?.version}</span>
          <button className="btn" onClick={close}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
