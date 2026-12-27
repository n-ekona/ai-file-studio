import { useCallback, useEffect, useMemo, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { CalendarEvent, CalendarEventsResult } from "../lib/types";
import { Icon } from "./icons";

/** Google カレンダーと Notion の予定をまとめて表示するビュー。 */
export function CalendarView() {
  const api = useStudio((s) => s.api);
  const [data, setData] = useState<CalendarEventsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    setError(null);
    try {
      const now = new Date();
      const timeMin = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toISOString();
      const timeMax = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 60).toISOString();
      setData(await api.calendarEvents({ timeMin, timeMax }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of data?.events || []) {
      const d = ev.allDay ? ev.start.slice(0, 10) : dayKey(new Date(ev.start));
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(ev);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  const openSettings = () => {
    useStudio.setState({ settingsTab: "integrations" });
    useStudio.getState().setModal("settings");
  };

  const g = data?.sources.google;
  const n = data?.sources.notion;
  const nothingConfigured = data && !g?.configured && !n?.configured;

  return (
    <div className="calendar-view">
      <div className="calendar-bar">
        <div className="calendar-title">
          <Icon name="calendar" size={15} /> 予定
        </div>
        <span className="muted small">Google カレンダー / Notion</span>
        <div className="calendar-actions">
          <button className="btn ghost small" onClick={openSettings}>
            <Icon name="settings" size={13} /> 連携を設定
          </button>
          <button className="btn ghost small" disabled={loading} onClick={() => void load()}>
            {loading ? <span className="spinner tiny" /> : <Icon name="refresh" size={13} />} 更新
          </button>
        </div>
      </div>

      {g?.configured && !g.ok && g.error ? <div className="calendar-warn">Google カレンダー: {g.error}</div> : null}
      {n?.configured && !n.ok && n.error ? <div className="calendar-warn">Notion: {n.error}</div> : null}
      {error ? <div className="calendar-warn">{error}</div> : null}

      {loading && !data ? (
        <div className="calendar-empty">
          <span className="spinner" /> 予定を読み込んでいます…
        </div>
      ) : null}

      {nothingConfigured ? (
        <div className="calendar-empty">
          <Icon name="calendar" size={30} />
          <h3>カレンダーが未設定です</h3>
          <p className="muted">
            「連携を設定」から Google カレンダーまたは Notion を接続すると、ここに予定が表示されます。
          </p>
          <button className="btn primary small" onClick={openSettings}>
            連携を設定
          </button>
        </div>
      ) : null}

      {data && !nothingConfigured && !groups.length && !loading ? (
        <div className="calendar-empty">
          <Icon name="calendar" size={30} />
          <h3>予定はありません</h3>
          <p className="muted">これから60日間の予定が見つかりませんでした。</p>
        </div>
      ) : null}

      <div className="calendar-list">
        {groups.map(([day, list]) => (
          <div key={day} className="calendar-day">
            <div className="calendar-day-head">
              <strong>{formatDay(day)}</strong>
              <span className="muted small">{day}</span>
            </div>
            {list.map((ev) => (
              <div key={ev.id} className={`calendar-event ${ev.source}`}>
                <div className="calendar-event-time">
                  {ev.allDay ? "終日" : formatRange(ev.start, ev.end)}
                </div>
                <div className="calendar-event-body">
                  <div className="calendar-event-title">{ev.title}</div>
                  {ev.location ? <div className="calendar-event-sub">{ev.location}</div> : null}
                </div>
                <span className={`calendar-source ${ev.source}`}>
                  {ev.source === "google" ? "Google" : "Notion"}
                </span>
                {ev.url && api?.openExternal ? (
                  <button
                    className="icon-btn tiny"
                    title="ブラウザで開く"
                    onClick={() => void api.openExternal?.(ev.url)}
                  >
                    <Icon name="external" size={12} />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function dayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDay(key: string) {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  const date = new Date(y, m - 1, d);
  const today = new Date();
  const todayKey = dayKey(today);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (key === todayKey) return "今日";
  if (key === dayKey(tomorrow)) return "明日";
  const week = ["日", "月", "火", "水", "木", "金", "土"][date.getDay()];
  return `${m}月${d}日（${week}）`;
}

function formatRange(start: string, end: string) {
  const s = new Date(start);
  const e = new Date(end);
  const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (Number.isNaN(s.getTime())) return start;
  if (Number.isNaN(e.getTime()) || e.getTime() <= s.getTime()) return hm(s);
  if (dayKey(s) !== dayKey(e)) return `${hm(s)} 〜 ${e.getMonth() + 1}/${e.getDate()} ${hm(e)}`;
  return `${hm(s)} 〜 ${hm(e)}`;
}
