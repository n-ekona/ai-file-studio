import { useEffect, useState } from "react";
import { useStudio } from "../store/useStudio";
import { formatBytes, formatNumber, KIND_LABEL } from "../lib/format";
import { Icon } from "./icons";
import { isDesktop } from "../lib/bridge";

/** Size of the open folder plus the free space of its drive, as numbers and a bar. */
function FolderUsage() {
  const api = useStudio((s) => s.api);
  const view = useStudio((s) => s.view);
  const epoch = useStudio((s) => s.thumbEpoch);
  const [size, setSize] = useState<{ bytes: number; files: number; complete: boolean } | null>(null);
  const [disk, setDisk] = useState<{ total: number; free: number; used: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!api || view.kind !== "folder" || !view.path) {
      setSize(null);
      setDisk(null);
      return;
    }
    let alive = true;
    setBusy(true);
    void Promise.all([
      api.folderSize(view.path, { force: epoch > 0 }).catch(() => null),
      api.diskUsage(view.path).catch(() => null),
    ])
      .then(([nextSize, nextDisk]) => {
        if (!alive) return;
        setSize(nextSize);
        setDisk(nextDisk);
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [api, view.kind, view.path, epoch]);

  if (view.kind !== "folder" || !view.path) return null;

  const bytes = size?.bytes ?? 0;
  const ratio = disk && disk.total ? Math.min(1, disk.used / disk.total) : 0;
  const tone = ratio >= 0.95 ? "full" : ratio >= 0.8 ? "warn" : "";

  return (
    <span
      className={`status-item folder-usage ${busy ? "busy" : ""}`}
      title={
        disk
          ? `このフォルダ ${formatBytes(bytes)}${size && !size.complete ? "以上" : ""}（${formatNumber(size?.files ?? 0)} ファイル）\nドライブ 使用 ${formatBytes(disk.used)} / ${formatBytes(disk.total)}・空き ${formatBytes(disk.free)}`
          : "このフォルダの合計サイズ"
      }
    >
      <Icon name="folder" size={12} />
      {size ? `${formatBytes(bytes)}${size.complete ? "" : "+"}` : "…"}
      <span className="muted">/ 空き {disk ? formatBytes(disk.free) : "—"}</span>
      <span className="usage-track">
        <span className={`usage-fill ${tone}`} style={{ width: `${Math.round(ratio * 100)}%` }} />
      </span>
    </span>
  );
}

export function StatusBar() {
  const listing = useStudio((s) => s.listing);
  const selection = useStudio((s) => s.selection);
  const settings = useStudio((s) => s.settings);
  const scanProgress = useStudio((s) => s.scanProgress);
  const aiProgress = useStudio((s) => s.aiProgress);
  const aiAnalyzing = useStudio((s) => s.aiAnalyzing);
  const [appMemMB, setAppMemMB] = useState<number | null>(null);
  const [appProcCount, setAppProcCount] = useState<number | null>(null);

  useEffect(() => {
    const api = useStudio.getState().api;
    if (!api || !isDesktop) return;
    let alive = true;
    const tick = async () => {
      try {
        const s = await api.systemStats();
        if (alive) {
          setAppMemMB(Math.round(s.appMemoryKB / 1024));
          setAppProcCount(s.processCount);
        }
      } catch {
        /* stats are optional */
      }
    };
    void tick();
    const id = window.setInterval(tick, 3000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const visible = listing.entries;
  const totalSize = visible.reduce((sum, e) => sum + e.size, 0);
  const kinds = visible.reduce<Record<string, number>>((acc, e) => {
    acc[e.kind] = (acc[e.kind] || 0) + 1;
    return acc;
  }, {});
  const selectedEntries = visible.filter((e) => selection.includes(e.path));
  const selectedSize = selectedEntries.reduce((sum, e) => sum + e.size, 0);

  return (
    <footer className="statusbar">
      <div className="status-left">
        <span className="status-item strong">
          {formatNumber(listing.total)} ファイル
          {listing.total !== visible.length ? <span className="muted"> （{formatNumber(visible.length)}件表示）</span> : null}
        </span>
        <span className="status-divider" />
        <span className="status-item">{formatBytes(totalSize)}</span>
        {selectedEntries.length ? (
          <>
            <span className="status-divider" />
            <span className="status-item accent">
              {formatNumber(selectedEntries.length)}件選択 · {formatBytes(selectedSize)}
            </span>
          </>
        ) : null}
        <span className="status-divider" />
        <span className="kind-pills">
          {Object.entries(kinds)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([kind, count]) => (
              <button
                key={kind}
                className={`kind-pill kind-${kind}`}
                onClick={() => void useStudio.getState().openQuery({ kinds: [kind as never] }, `${KIND_LABEL[kind] || kind}のみ`)}
                title={`${KIND_LABEL[kind] || kind}だけを表示`}
              >
                {KIND_LABEL[kind] || kind} {count}
              </button>
            ))}
        </span>
      </div>

      <div className="status-right">
        {scanProgress ? (
          <span className="status-item muted">
            <span className="spinner tiny" /> インデックス {formatNumber(scanProgress.indexed || 0)}件
          </span>
        ) : null}
        {aiAnalyzing || aiProgress ? (
          <span className="status-item ai">
            <Icon name="sparkles" size={13} /> {aiAnalyzing || `AI解析 ${aiProgress?.index ?? 0}/${aiProgress?.total ?? 0}`}
          </span>
        ) : null}
        <FolderUsage />
        {appMemMB != null ? (
          <span
            className="status-item muted"
            title={`アプリ全体のメモリ使用量（全プロセス合計）${appProcCount ? ` · ${appProcCount} プロセス` : ""}`}
          >
            RAM {appMemMB} MB
          </span>
        ) : null}
        <div className="size-slider" title="サムネイルサイズ">
          <Icon name="grid" size={12} />
          <input
            type="range"
            min={96}
            max={360}
            step={8}
            value={settings.thumbSize}
            onChange={(e) => void useStudio.getState().patchSettings({ thumbSize: Number(e.target.value) })}
          />
          <Icon name="grid" size={17} />
        </div>
        <span className="status-item muted">{settings.thumbSize}px</span>
      </div>
    </footer>
  );
}
