import { useEffect, useMemo, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { FileEntry } from "../lib/types";
import { renderMarkdown, sanitizeHtml } from "../lib/markdown";

interface NbOutput {
  output_type?: string;
  name?: string;
  text?: string | string[];
  data?: Record<string, string | string[]>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

interface NbCell {
  cell_type?: string;
  source?: string | string[];
  execution_count?: number | null;
  outputs?: NbOutput[];
}

interface Notebook {
  cells?: NbCell[];
  metadata?: { language_info?: { name?: string }; kernelspec?: { display_name?: string; name?: string } };
}

const joinText = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value.join("") : (value ?? "");

/** Strip ANSI colour codes from error tracebacks. */
const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

function OutputView({ output }: { output: NbOutput }) {
  const type = output.output_type || "";
  if (type === "stream") {
    const text = joinText(output.text);
    return <pre className={`nb-output stream ${output.name === "stderr" ? "stderr" : ""}`}>{text}</pre>;
  }
  if (type === "error") {
    const traceback = output.traceback?.length
      ? stripAnsi(output.traceback.join("\n"))
      : `${output.ename || "Error"}: ${output.evalue || ""}`;
    return <pre className="nb-output error">{traceback}</pre>;
  }
  const data = output.data || {};
  // display_data / execute_result: prefer rich content, fall back to plain text.
  if (typeof data["image/png"] === "string") {
    return (
      <div className="nb-output image">
        <img src={`data:image/png;base64,${data["image/png"]}`} alt="出力画像" loading="lazy" />
      </div>
    );
  }
  if (typeof data["image/jpeg"] === "string") {
    return (
      <div className="nb-output image">
        <img src={`data:image/jpeg;base64,${data["image/jpeg"]}`} alt="出力画像" loading="lazy" />
      </div>
    );
  }
  if (typeof data["image/svg+xml"] === "string") {
    return (
      <div className="nb-output image">
        <img src={`data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(data["image/svg+xml"])))}`} alt="出力画像" loading="lazy" />
      </div>
    );
  }
  if (data["text/html"] !== undefined) {
    const html = sanitizeHtml(joinText(data["text/html"]));
    return <div className="nb-output html" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  if (data["text/plain"] !== undefined) {
    return <pre className="nb-output">{joinText(data["text/plain"])}</pre>;
  }
  return null;
}

/** Jupyter notebook (.ipynb) viewer: markdown cells are rendered, code cells keep their outputs. */
export function NotebookPreview({ entry }: { entry: FileEntry }) {
  const api = useStudio((s) => s.api)!;
  const [state, setState] = useState<{ text: string; truncated: boolean; error?: string } | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let alive = true;
    setState(null);
    // Notebooks carry base64 images, so read with a much larger cap than plain text.
    api
      .readText(entry.path, { max: 24 * 1024 * 1024 })
      .then((r) => alive && setState({ text: r.text, truncated: r.truncated }))
      .catch((err) => alive && setState({ text: "", truncated: false, error: (err as Error).message }));
    return () => {
      alive = false;
    };
  }, [api, entry.path]);

  const parsed = useMemo(() => {
    if (!state?.text) return { nb: null as Notebook | null, error: "" };
    try {
      const nb = JSON.parse(state.text) as Notebook;
      if (!nb || !Array.isArray(nb.cells)) return { nb: null, error: "ノートブックの形式ではありません（cells が見つかりません）" };
      return { nb, error: "" };
    } catch {
      return { nb: null, error: state.truncated ? "ファイルが大きすぎるため全体を読み込めませんでした" : "ノートブックを読み込めませんでした（JSON 形式ではありません）" };
    }
  }, [state]);

  if (!state) return <div className="media-loading"><span className="spinner" /> 読み込み中…</div>;
  if (state.error) return <div className="media-error">{state.error}</div>;
  if (parsed.error || !parsed.nb) return <div className="media-error">{parsed.error}</div>;

  const nb = parsed.nb;
  const cells = nb.cells || [];
  const baseDir = entry.path.replace(/[\\/][^\\/]+$/, "");
  const resolveImage = (src: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return src;
    return api.fileUrl(`${baseDir}\\${src.replace(/^\.?[\\/]/, "").replace(/\//g, "\\")}`);
  };
  const kernel = nb.metadata?.kernelspec?.display_name || nb.metadata?.language_info?.name || "";
  const codeCount = cells.filter((c) => c.cell_type === "code").length;

  return (
    <div className="notebook-preview">
      <div className="nb-head">
        <span className="nb-meta">
          {cells.length} セル · コード {codeCount}
          {kernel ? ` · ${kernel}` : ""}
        </span>
        <button className="btn ghost small" onClick={() => setShowSource((v) => !v)}>
          {showSource ? "描画表示" : "ソース表示"}
        </button>
      </div>
      {state.truncated ? <div className="notice">大きいファイルのため先頭のみ表示しています</div> : null}
      {showSource ? (
        <pre className="nb-raw">{state.text}</pre>
      ) : (
        <div className="nb-cells">
          {cells.map((cell, i) => {
            const type = cell.cell_type || "code";
            const source = joinText(cell.source);
            if (type === "markdown") {
              return (
                <div className="nb-cell markdown md-body" key={i}>
                  <div
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(source, resolveImage) }}
                  />
                </div>
              );
            }
            if (type === "raw") {
              return (
                <div className="nb-cell raw" key={i}>
                  <pre className="nb-raw">{source}</pre>
                </div>
              );
            }
            const outputs = cell.outputs || [];
            return (
              <div className="nb-cell code" key={i}>
                <div className="nb-code-head">
                  <span className="nb-prompt">In [{cell.execution_count ?? " "}]:</span>
                </div>
                <pre className="nb-code">
                  <code>{source}</code>
                </pre>
                {outputs.length ? (
                  <div className="nb-outputs">
                    <div className="nb-prompt out">Out:</div>
                    {outputs.map((o, j) => (
                      <OutputView output={o} key={j} />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
