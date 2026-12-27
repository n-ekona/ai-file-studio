// Small Markdown -> HTML renderer for notebook markdown cells.
// It escapes raw HTML first, so notebook content can never inject markup.
// Covers the constructs notebooks use: headings, emphasis, inline code, links,
// images, fenced code, blockquotes, lists (nested), tables, rules and paragraphs.

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeUrl(url: string, allowDataImage: boolean): string | null {
  const trimmed = url.trim();
  if (/^(https?:|mailto:|#|\/|\.{0,2}\/)/i.test(trimmed)) return trimmed;
  if (allowDataImage && /^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(trimmed)) return trimmed;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed; // relative path
  return null;
}

function inline(source: string, resolveImage?: (src: string) => string): string {
  // Protect inline code first so ** and _ inside it stay literal.
  const codes: string[] = [];
  let text = source.replace(/`([^`]+)`/g, (_m, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = escapeHtml(text);

  // Images before links.
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, alt, url) => {
    const safe = safeUrl(url, true);
    if (!safe) return alt;
    let src = safe;
    if (resolveImage && !/^[a-z][a-z0-9+.-]*:/i.test(src)) src = resolveImage(src);
    return `<img src="${escapeHtml(src)}" alt="${alt}" loading="lazy" />`;
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
    const safe = safeUrl(url, false);
    if (!safe) return label;
    return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  text = text.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g, (_m, lead, url) => {
    return `${lead}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  text = text
    .replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_([^_\s][^_]*)_/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");

  text = text.replace(/\u0000(\d+)\u0000/g, (_m, i) => codes[Number(i)] ?? "");
  return text;
}

const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((c) => c.trim());
}

function renderBlocks(lines: string[], resolveImage?: (src: string) => string): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const lang = fence[2] || "";
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${marker}{3,}\\s*$`).test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++; // closing fence
      out.push(
        `<pre class="md-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ""}><code>${escapeHtml(body.join("\n"))}</code></pre>`,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2], resolveImage)}</h${level}>`);
      i++;
      continue;
    }

    if (HR.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(lines[i].replace(QUOTE, ""));
        i++;
      }
      out.push(`<blockquote>${renderBlocks(body, resolveImage)}</blockquote>`);
      continue;
    }

    // Table: header row, separator row, body rows.
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const thead = head.map((c) => `<th>${inline(c, resolveImage)}</th>`).join("");
      const tbody = rows
        .map((r) => `<tr>${head.map((_h, c) => `<td>${inline(r[c] || "", resolveImage)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table class="md-table"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>`);
      continue;
    }

    if (LIST_ITEM.test(line)) {
      // Gather the whole list block, then build nested lists from indentation.
      const items: { indent: number; ordered: boolean; text: string }[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m) {
          items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3] });
          i++;
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
          // Continuation line of the previous item.
          items[items.length - 1].text += "\n" + lines[i].trim();
          i++;
        } else if (!lines[i].trim()) {
          // A blank line ends the list unless the next line is still an item.
          const next = lines[i + 1];
          if (next && LIST_ITEM.test(next)) {
            i++;
            continue;
          }
          break;
        } else {
          break;
        }
      }
      let html = "";
      const stack: { indent: number; ordered: boolean }[] = [];
      for (const item of items) {
        while (stack.length && item.indent < stack[stack.length - 1].indent) {
          const top = stack.pop()!;
          html += top.ordered ? "</ol>" : "</ul>";
        }
        if (!stack.length || item.indent > stack[stack.length - 1].indent) {
          stack.push({ indent: item.indent, ordered: item.ordered });
          html += item.ordered ? "<ol>" : "<ul>";
        } else if (stack[stack.length - 1].ordered !== item.ordered) {
          const top = stack.pop()!;
          html += top.ordered ? "</ol>" : "</ul>";
          stack.push({ indent: item.indent, ordered: item.ordered });
          html += item.ordered ? "<ol>" : "<ul>";
        }
        html += `<li>${item.text.split("\n").map((t) => inline(t, resolveImage)).join("<br />")}</li>`;
      }
      while (stack.length) {
        const top = stack.pop()!;
        html += top.ordered ? "</ol>" : "</ul>";
      }
      out.push(html);
      continue;
    }

    // Paragraph: collect lines until a blank line or a new block starts.
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE.test(lines[i]) &&
      !HEADING.test(lines[i]) &&
      !HR.test(lines[i]) &&
      !QUOTE.test(lines[i]) &&
      !LIST_ITEM.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
    ) {
      para.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${para.map((t) => inline(t, resolveImage)).join("<br />")}</p>`);
  }
  return out.join("\n");
}

export function renderMarkdown(source: string, resolveImage?: (src: string) => string): string {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  return renderBlocks(lines, resolveImage);
}

/**
 * Keep notebook HTML outputs safe: scripts, frames, styles and event handlers are
 * removed. Runs in the renderer, where DOMParser is available.
 */
export function sanitizeHtml(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(`<div id="md-root">${html}</div>`, "text/html");
    const root = doc.getElementById("md-root");
    if (!root) return "";
    const blocked = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "LINK", "META", "BASE", "FORM"]);
    const walk = (node: Element) => {
      for (const child of Array.from(node.children)) {
        if (blocked.has(child.tagName.toUpperCase())) {
          child.remove();
          continue;
        }
        for (const attr of Array.from(child.attributes)) {
          const name = attr.name.toLowerCase();
          const value = attr.value.trim().toLowerCase();
          if (name.startsWith("on")) child.removeAttribute(attr.name);
          else if ((name === "href" || name === "src" || name === "xlink:href") && /^\s*javascript:/i.test(value)) {
            child.removeAttribute(attr.name);
          } else if (name === "style" && /expression\(|javascript:/i.test(value)) {
            child.removeAttribute(attr.name);
          }
        }
        walk(child);
      }
    };
    walk(root);
    return root.innerHTML;
  } catch {
    return escapeHtml(html);
  }
}
