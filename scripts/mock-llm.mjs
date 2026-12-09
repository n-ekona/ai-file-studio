// Minimal OpenAI-compatible server used by scripts/ai-smoke.mjs.
// It lets the AI pipeline (tools, proposals, analysis) be tested without a real model.
import http from "node:http";

export function startMockLlm(port = 13999) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const send = (obj) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (req.url?.endsWith("/models")) {
      return send({ object: "list", data: [{ id: "mock-model" }, { id: "mock-vision" }] });
    }
    if (!req.url?.endsWith("/chat/completions")) {
      res.writeHead(404).end("{}");
      return;
    }

    const messages = body.messages || [];
    const flat = messages
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content || "");
    const hasTools = Array.isArray(body.tools) && body.tools.length;
    const usedTool = messages.some((m) => m.role === "tool");

    // 1) tool-calling demo: ask for a folder summary once, then answer.
    if (hasTools && !usedTool) {
      return send({
        model: "mock-model",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "folder_summary", arguments: JSON.stringify({ roots: [] }) },
                },
              ],
            },
          },
        ],
      });
    }

    // 2) organize proposal
    if (flat.includes("整理案を作って") || flat.includes("このフォルダを整理") || flat.includes("ファイル一覧（name")) {
      const root = /フォルダ: (.+)/.exec(flat)?.[1]?.trim() || "D:\\tmp";
      const lines = flat.split("\n").filter((l) => l.includes("\t"));
      const ops = [];
      const groups = new Map();
      for (const line of lines.slice(0, 6)) {
        const [name, , , kind] = line.split("\t");
        if (!name || name.includes(" ")) continue;
        const folder = kind === "image" ? "01_Images" : kind === "video" ? "02_Videos" : "05_Other";
        groups.set(folder, (groups.get(folder) || 0) + 1);
        ops.push({
          type: "move",
          source: `${root}\\${name.trim()}`,
          destination: `${root}\\${folder}\\${name.trim()}`,
          reason: `${kind}ファイル`,
          confidence: kind === "image" ? 0.95 : 0.4,
        });
      }
      const operations = [
        ...[...groups.keys()].map((g) => ({
          type: "create_folder",
          destination: `${root}\\${g}`,
          reason: "分類先フォルダ",
        })),
        ...ops,
        // The app must reject these two:
        { type: "delete", source: `${root}\\keep.txt`, reason: "不要" },
        { type: "move", source: `${root}\\ghost.png`, destination: `${root}\\01_Images\\ghost.png`, reason: "存在しない" },
      ];
      return send({
        model: "mock-model",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify({
                summary: "画像と動画に分ける整理案です。",
                analysis: { total: lines.length, byKind: { image: 1, video: 1 } },
                groups: [...groups.entries()].map(([name, count]) => ({ name, count })),
                operations,
                unclassified: [],
              }),
            },
          },
        ],
      });
    }

    // 3) image analysis
    if (flat.includes("この画像を")) {
      return send({
        model: "mock-vision",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({ summary: "テスト用の画像です", category: "photo", tags: ["テスト", "画像"], text: "", confidence: 0.88 }),
            },
          },
        ],
      });
    }

    // 4) natural language search
    if (flat.includes("検索条件JSON")) {
      return send({
        model: "mock-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({ text: "", kinds: ["video"], minSize: 1073741824, orderBy: "size", interpretation: "1GB以上の動画" }),
            },
          },
        ],
      });
    }

    // 5) plain answer
    return send({
      model: "mock-model",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `モック応答: ${userText.slice(0, 40)}` } }],
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, port }));
  });
}

if (process.argv[1] && process.argv[1].endsWith("mock-llm.mjs")) {
  const port = Number(process.env.PORT || 13999);
  startMockLlm(port).then(() => console.log(`mock LLM on http://127.0.0.1:${port}/v1`));
}
