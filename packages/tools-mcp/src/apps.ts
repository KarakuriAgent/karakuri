// サーバーが用意した画面（公式の拡張 io.modelcontextprotocol/ui）。HTML と、それを描くものをそろえる
import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import type { AppDomains, AppViewData } from "@karakuri/core";
import type { Connection } from "./connections.js";

const MIME = "text/html;profile=mcp-app";
const MAX_HTML_CHARS = 5_000_000;
const MAX_RESULT_CHARS = 2_000_000;
const MAX_DOMAINS = 50;
const READ_TIMEOUT_MS = 20_000;
const LIST_TIMEOUT_MS = 30_000;
/** 変わったと知らせてこないサーバーのために、たまに取り直す */
const KEEP_MS = 5 * 60_000;

/** サーバーに伝える、画面を出せるという印 */
export const uiExtension = { "io.modelcontextprotocol/ui": { mimeTypes: [MIME] } };

type Who = "model" | "app";
export const visibleTo = (t: Tool, who: Who): boolean => {
  const v = (t._meta?.ui as { visibility?: unknown } | undefined)?.visibility;
  return !Array.isArray(v) || v.includes(who);
};

const uriOf = (t: Tool): string | undefined => {
  const uri = (t._meta?.ui as { resourceUri?: unknown } | undefined)?.resourceUri ?? t._meta?.["ui/resourceUri"];
  return typeof uri === "string" && uri.startsWith("ui://") ? uri : undefined;
};

const lists = new WeakMap<Connection, { at: number; tools: Promise<Map<string, Tool>> }>();
export const forgetTools = (c: Connection) => void lists.delete(c);

/** 画面専用のものも入った一覧。保存してある定義には、どれに画面が付くかを書いていない */
export function toolsOf(c: Connection): Promise<Map<string, Tool>> {
  const cur = lists.get(c);
  if (cur && Date.now() - cur.at < KEEP_MS) return cur.tools;
  const tools = c.client.listTools(undefined, { timeout: LIST_TIMEOUT_MS, cacheMode: "refresh" }).then((r) => new Map(r.tools.map((t) => [t.name, t])));
  lists.set(c, { at: Date.now(), tools });
  tools.catch(() => forgetTools(c));
  return tools;
}

/** CSP にそのまま書くので、形の合うものだけを通す */
const ORIGIN = /^(https|wss):\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/;
const origins = (v: unknown): string[] => {
  if (!Array.isArray(v)) return [];
  const all = v.flatMap((x) => (typeof x === "string" ? [x.trim().toLowerCase().replace(/\/$/, "")] : []));
  return [...new Set(all.filter((x) => ORIGIN.test(x)))].slice(0, MAX_DOMAINS);
};

/** 画面がなければ undefined */
export async function viewOf(c: Connection, name: string, args: unknown, result: CallToolResult, signal?: AbortSignal): Promise<AppViewData | undefined> {
  if (result.isError || !c.client.getServerCapabilities()?.resources) return undefined;
  const tool = (await toolsOf(c)).get(name);
  const uri = tool && uriOf(tool);
  if (!uri) return undefined;
  const { contents } = await c.client.readResource({ uri }, { timeout: READ_TIMEOUT_MS, cacheMode: "refresh", ...(signal ? { signal } : {}) });
  const page = contents.find((x) => x.mimeType?.replace(/\s+/g, "").toLowerCase() === MIME);
  if (!page) throw new Error("画面の HTML がありません");
  const html = "text" in page && typeof page.text === "string" ? page.text : "blob" in page && typeof page.blob === "string" ? Buffer.from(page.blob, "base64").toString("utf8") : "";
  if (!html || html.length > MAX_HTML_CHARS) throw new Error("画面の HTML が空か、大きすぎます");
  if (JSON.stringify([args, result, tool]).length > MAX_RESULT_CHARS) throw new Error("画面に渡す結果が大きすぎます");
  const { csp } = (page._meta?.ui ?? {}) as { csp?: Record<string, unknown> };
  const domains: AppDomains = { connect: origins(csp?.connectDomains), resource: origins(csp?.resourceDomains), frame: origins(csp?.frameDomains) };
  return { title: tool.title ?? tool.annotations?.title ?? name, html, domains, args: args ?? {}, result, definition: tool };
}
