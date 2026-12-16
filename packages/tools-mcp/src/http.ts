import { invalid, isLoopback, type ToolDriver, type ToolProviderRuntime } from "@karakuri/core";
import { openHttp, type HttpTarget } from "./connections.js";
import { mcpDriver } from "./driver.js";

function parseUrl(raw: unknown, secure: boolean): string {
  let url: URL;
  try {
    url = new URL(typeof raw === "string" ? raw.trim() : "");
  } catch {
    throw invalid("URL の形が正しくありません");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw invalid("URL は http か https で始めてください");
  if (url.username || url.password) throw invalid("URL にユーザー名やパスワードを書かないでください。トークンの欄に入れてください");
  if (secure && url.protocol !== "https:" && !isLoopback(url.href)) throw invalid("トークンを使うときは、https の URL にしてください");
  url.hash = "";
  return url.href;
}

const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** 通信の形を決めるもの。上書きさせない */
const RESERVED = new Set(["host", "content-length", "content-type", "accept", "connection", "transfer-encoding", "cookie", "mcp-session-id", "mcp-protocol-version"]);

async function httpTarget(p: ToolProviderRuntime): Promise<HttpTarget> {
  const { url, auth, header } = p.config as { url: string; auth: string; header?: string };
  if (auth !== "token") return { url, headers: {} };
  const token = await p.secret("token");
  if (!token) throw invalid("トークンが設定されていません");
  return { url, headers: header ? { [header]: token } : { Authorization: `Bearer ${token}` } };
}

/** URL でつなぐ MCP サーバー */
export function mcpHttpTools(): ToolDriver {
  return {
    ...mcpDriver({ target: httpTarget, open: openHttp }),
    kind: "mcp-http",
    label: "MCP（URL）",
    description: "外の MCP サーバーに URL でつなぎ、その道具を使う",
    fields: [
      { name: "url", label: "URL", type: "url", required: true, hint: "例: https://example.com/mcp" },
      {
        name: "auth",
        label: "認証",
        type: "select",
        required: true,
        options: [
          { value: "none", label: "なし" },
          { value: "token", label: "トークン" },
        ],
      },
      { name: "token", label: "トークン", type: "secret", required: true, when: { field: "auth", value: "token" } },
      { name: "header", label: "ヘッダーの名前", type: "text", hint: "省略すると Authorization に Bearer を付けて送ります。ほかの名前では、値をそのまま送ります", when: { field: "auth", value: "token" } },
    ],
    parseConfig: (raw) => {
      const auth = raw.auth ?? "none";
      if (auth !== "none" && auth !== "token") throw invalid("認証の方法を選んでください");
      const url = parseUrl(raw.url, auth !== "none");
      const header = auth === "token" && typeof raw.header === "string" ? raw.header.trim() : "";
      if (header && (!HEADER.test(header) || RESERVED.has(header.toLowerCase()))) throw invalid("そのヘッダーの名前は使えません");
      return { url, auth, ...(header ? { header } : {}) };
    },
  };
}
