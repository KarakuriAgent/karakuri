import { invalid, isLoopback, type ToolDriver, type ToolProviderRuntime } from "@karakuri/core";
import { openHttp, type HttpTarget } from "./connections.js";
import { mcpDriver } from "./driver.js";
import { OAuth, OAUTH_SECRET } from "./oauth.js";

function parseUrl(raw: unknown, secure: boolean): string {
  let url: URL;
  try {
    url = new URL(typeof raw === "string" ? raw.trim() : "");
  } catch {
    throw invalid("URL の形が正しくありません");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw invalid("URL は http か https で始めてください");
  if (url.username || url.password) throw invalid("URL にユーザー名やパスワードを書かないでください。トークンの欄に入れてください");
  if (secure && url.protocol !== "https:" && !isLoopback(url.href)) throw invalid("認証を使うときは、https の URL にしてください");
  url.hash = "";
  return url.href;
}

const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** 通信の形を決めるもの。上書きさせない */
const RESERVED = new Set(["host", "content-length", "content-type", "accept", "connection", "transfer-encoding", "cookie", "mcp-session-id", "mcp-protocol-version"]);

async function httpTarget(p: ToolProviderRuntime, oauth: OAuth): Promise<HttpTarget> {
  const { url, auth, header } = p.config as { url: string; auth: string; header?: string };
  if (auth === "oauth" || auth === "client") return { url, headers: {}, auth: oauth.transport(p) };
  if (auth !== "token") return { url, headers: {} };
  const token = await p.secret("token");
  if (!token) throw invalid("トークンが設定されていません");
  return { url, headers: header ? { [header]: token } : { Authorization: `Bearer ${token}` } };
}

/** URL でつなぐ MCP サーバー */
export function mcpHttpTools(): ToolDriver {
  const oauth = new OAuth();
  return {
    ...mcpDriver({ target: (p) => httpTarget(p, oauth), open: openHttp }),
    login: oauth.login,
    internalSecrets: [OAUTH_SECRET],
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
          { value: "oauth", label: "ログイン（OAuth）" },
          { value: "client", label: "鍵だけのログイン" },
        ],
      },
      { name: "token", label: "トークン", type: "secret", required: true, when: { field: "auth", value: "token" } },
      { name: "header", label: "ヘッダーの名前", type: "text", hint: "省略すると Authorization に Bearer を付けて送ります。ほかの名前では、値をそのまま送ります", when: { field: "auth", value: "token" } },
      { name: "clientId", label: "クライアント ID", type: "text", hint: "ログインでは、自動で登録できないサーバーのときだけ入力します。鍵だけのログインでは必須です", when: { field: "auth", value: ["oauth", "client"] } },
      { name: "clientSecret", label: "クライアントシークレット", type: "secret", hint: "クライアント ID と一緒に発行されたときだけ。保存時に暗号化されます", when: { field: "auth", value: ["oauth", "client"] } },
      { name: "scope", label: "権限（scope）", type: "text", hint: "省略すると、サーバーの指定に従います", when: { field: "auth", value: ["oauth", "client"] } },
    ],
    parseConfig: (raw) => {
      const auth = raw.auth ?? "none";
      if (auth !== "none" && auth !== "token" && auth !== "oauth" && auth !== "client") throw invalid("認証の方法を選んでください");
      const url = parseUrl(raw.url, auth !== "none");
      const header = auth === "token" && typeof raw.header === "string" ? raw.header.trim() : "";
      if (header && (!HEADER.test(header) || RESERVED.has(header.toLowerCase()))) throw invalid("そのヘッダーの名前は使えません");
      const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
      const oauthUsed = auth === "oauth" || auth === "client";
      const clientId = oauthUsed ? text(raw.clientId) : "";
      const scope = oauthUsed ? text(raw.scope) : "";
      if (auth === "client" && !clientId) throw invalid("クライアント ID を入力してください");
      return { url, auth, ...(header ? { header } : {}), ...(clientId ? { clientId } : {}), ...(scope ? { scope } : {}) };
    },
  };
}
