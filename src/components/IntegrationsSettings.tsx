import { useEffect, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { IntegrationStatus } from "../lib/types";
import { Icon } from "./icons";

/** 設定 → 予定・Notion: Google カレンダーと Notion の連携設定。 */
export function IntegrationsSettings() {
  const api = useStudio((s) => s.api);
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [notionToken, setNotionToken] = useState("");
  const [databases, setDatabases] = useState<{ id: string; title: string; url: string }[]>([]);
  const [dbPick, setDbPick] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [googleMsg, setGoogleMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [notionMsg, setNotionMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    if (!api) return;
    try {
      const s = await api.integrationsStatus();
      setStatus(s);
      setClientId((prev) => prev || s.google.clientId || "");
      setDbPick((prev) => prev || s.notion.databaseId || "");
    } catch (err) {
      setGoogleMsg({ ok: false, text: (err as Error).message });
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  if (!api) return <div className="settings-empty">デスクトップ版で利用できます。</div>;

  const saveGoogle = async () => {
    setBusy("save-google");
    setGoogleMsg(null);
    try {
      const s = await api.saveGoogleCredentials({ clientId, clientSecret: clientSecret || undefined });
      setStatus(s);
      setClientSecret("");
      setGoogleMsg({ ok: true, text: "クライアント情報を保存しました" });
    } catch (err) {
      setGoogleMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const connectGoogle = async () => {
    setBusy("connect-google");
    setGoogleMsg(null);
    try {
      const s = await api.connectGoogle({ clientId, clientSecret: clientSecret || undefined });
      setStatus(s);
      setClientSecret("");
      setGoogleMsg({ ok: true, text: "Google カレンダーに接続しました" });
    } catch (err) {
      setGoogleMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const disconnectGoogle = async () => {
    setBusy("disconnect-google");
    setGoogleMsg(null);
    try {
      setStatus(await api.disconnectGoogle());
      setGoogleMsg({ ok: true, text: "接続を解除しました" });
    } catch (err) {
      setGoogleMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const loadNotion = async (saveToken: boolean) => {
    if (saveToken && !notionToken.trim()) {
      setNotionMsg({ ok: false, text: "Notion のトークンを入力してください" });
      return;
    }
    setBusy("notion");
    setNotionMsg(null);
    try {
      const list = await api.notionDatabases(notionToken.trim() || undefined);
      if (saveToken) {
        setStatus(await api.saveNotion({ token: notionToken.trim() }));
        setNotionToken("");
      }
      setDatabases(list);
      setNotionMsg(
        list.length
          ? { ok: true, text: `${list.length}件のデータベースが見つかりました。予定に使うものを選んでください。` }
          : { ok: true, text: "データベースが見つかりませんでした。Notion の連携でデータベースを共有してください。" },
      );
    } catch (err) {
      setNotionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const pickDatabase = async (id: string) => {
    setDbPick(id);
    setBusy("notion-save");
    try {
      const db = databases.find((d) => d.id === id);
      setStatus(
        await api.saveNotion({
          databaseId: id,
          databaseName: db?.title || "",
          dateProperty: "",
        }),
      );
      setNotionMsg({ ok: true, text: id ? `「${db?.title || "データベース"}」を予定に使います` : "データベースを解除しました" });
    } catch (err) {
      setNotionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const clearNotionToken = async () => {
    setBusy("notion-clear");
    try {
      setStatus(await api.saveNotion({ clearToken: true, databaseId: "", databaseName: "" }));
      setDatabases([]);
      setDbPick("");
      setNotionMsg({ ok: true, text: "Notion の接続を解除しました" });
    } catch (err) {
      setNotionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-form integrations-settings">
      <div className="notice">
        <Icon name="calendar" size={13} />
        <div>
          <strong>予定の表示</strong>
          <p className="small muted">
            連携した予定は、サイドバーの「予定」→「予定を見る」で確認できます。認証情報は OS の暗号化ストレージ（Windows DPAPI）で保護されます。
          </p>
        </div>
      </div>

      <div className="integration-card">
        <div className="integration-head">
          <strong>Google カレンダー</strong>
          {status?.google.connected ? (
            <span className="badge soft ok">接続済み</span>
          ) : (
            <span className="badge soft">未接続</span>
          )}
        </div>
        <p className="muted small">
          Google Cloud Console で「Calendar API」を有効にし、OAuth クライアントID を「デスクトップ アプリ」で作成してください。
          クライアントIDとシークレットを入力して「Google に接続」を押すと、ブラウザで承認画面が開きます。
        </p>
        <label className="field">
          <span>クライアントID</span>
          <input
            value={clientId}
            placeholder="xxxxxxxx.apps.googleusercontent.com"
            onChange={(e) => setClientId(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>クライアントシークレット</span>
          <input
            type="password"
            value={clientSecret}
            placeholder={status?.google.clientSecretSet ? "•••••••• 保存済み（変更する場合のみ入力）" : "GOCSPX-…"}
            onChange={(e) => setClientSecret(e.target.value)}
            autoComplete="off"
          />
        </label>
        <div className="form-actions">
          <button className="btn ghost small" disabled={busy !== null || !clientId.trim()} onClick={() => void saveGoogle()}>
            {busy === "save-google" ? <span className="spinner tiny" /> : <Icon name="check" size={13} />} 保存
          </button>
          <button
            className="btn primary small"
            disabled={busy !== null || !clientId.trim() || (!clientSecret.trim() && !status?.google.clientSecretSet)}
            onClick={() => void connectGoogle()}
          >
            {busy === "connect-google" ? <span className="spinner tiny" /> : <Icon name="external" size={13} />}
            {status?.google.connected ? "再接続" : "Google に接続"}
          </button>
          {status?.google.connected ? (
            <button className="btn ghost small danger" disabled={busy !== null} onClick={() => void disconnectGoogle()}>
              接続解除
            </button>
          ) : null}
        </div>
        {googleMsg ? <div className={`test-result ${googleMsg.ok ? "ok" : "ng"}`}>{googleMsg.text}</div> : null}
      </div>

      <div className="integration-card">
        <div className="integration-head">
          <strong>Notion</strong>
          {status?.notion.tokenSet ? (
            <span className="badge soft ok">トークン保存済み</span>
          ) : (
            <span className="badge soft">未接続</span>
          )}
        </div>
        <p className="muted small">
          Notion の「インテグレーションを作成」でトークンを発行し、予定として表示したいデータベースにそのインテグレーションを共有してください。
          日付プロパティを持つデータベースを選ぶと、その予定が表示されます。
        </p>
        <label className="field">
          <span>インテグレーショントークン</span>
          <input
            type="password"
            value={notionToken}
            placeholder={status?.notion.tokenSet ? "•••••••• 保存済み（変更する場合のみ入力）" : "ntn_… / secret_…"}
            onChange={(e) => setNotionToken(e.target.value)}
            autoComplete="off"
          />
        </label>
        <div className="form-actions">
          <button
            className="btn primary small"
            disabled={busy !== null || !notionToken.trim()}
            onClick={() => void loadNotion(true)}
          >
            {busy === "notion" ? <span className="spinner tiny" /> : <Icon name="refresh" size={13} />} 保存してデータベース一覧を取得
          </button>
          {status?.notion.tokenSet ? (
            <>
              <button className="btn ghost small" disabled={busy !== null} onClick={() => void loadNotion(false)}>
                データベース一覧を再取得
              </button>
              <button className="btn ghost small danger" disabled={busy !== null} onClick={() => void clearNotionToken()}>
                接続解除
              </button>
            </>
          ) : null}
        </div>
        {databases.length ? (
          <label className="field">
            <span>予定に使うデータベース</span>
            <select value={dbPick} onChange={(e) => void pickDatabase(e.target.value)} disabled={busy !== null}>
              <option value="">選択してください</option>
              {databases.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {status?.notion.databaseId ? (
          <p className="muted small">
            選択中: <strong>{status.notion.databaseName || status.notion.databaseId}</strong>
            {status.notion.dateProperty ? `（日付プロパティ: ${status.notion.dateProperty}）` : ""}
          </p>
        ) : null}
        {notionMsg ? <div className={`test-result ${notionMsg.ok ? "ok" : "ng"}`}>{notionMsg.text}</div> : null}
      </div>
    </div>
  );
}
