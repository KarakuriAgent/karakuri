// 外のサーバーが用意した画面（MCP Apps）。中身は信用しない。外への通信と道具の呼び出しは、ここで止める
import { invalid, notFound } from "../domain/errors.js";
import type { AppView } from "../domain/types.js";
import type { Logger, Stores } from "../ports/index.js";
import type { ToolGate } from "./tool-gate.js";
import { isExposed, type ToolService } from "./tool-service.js";

export interface AppViewInfo {
  id: string;
  title: string;
  /** 提供元の名前 */
  from: string;
  args: unknown;
  result: unknown;
  definition: unknown;
  /** まだ許していない通信先。空なら、宣言されたものはすべて許してある */
  blocked: string[];
}

/** confirm なら、まだ実行していない。ユーザーに聞いてから confirmed を付けて呼び直す */
export type AppCallResult = { result: unknown } | { confirm: { label: string; reasons?: string[] } };

const domainsOf = (v: AppView) => [...new Set([...v.domains.connect, ...v.domains.resource, ...v.domains.frame])];

/** 画面から外に出せるものを決める。karakuri 自身も、許していない先も読めない */
export function appCsp(v: Pick<AppView, "domains">, allowed: string[]): string {
  const ok = (xs: string[]) => xs.filter((x) => allowed.includes(x));
  const list = (...xs: string[]) => xs.join(" ") || "'none'";
  const resource = ok(v.domains.resource);
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src ${list("'unsafe-inline'", ...resource)}`,
    `style-src ${list("'unsafe-inline'", ...resource)}`,
    `img-src ${list("data:", "blob:", ...resource)}`,
    `media-src ${list("data:", "blob:", ...resource)}`,
    `font-src ${list("data:", ...resource)}`,
    `connect-src ${list(...ok(v.domains.connect))}`,
    `frame-src ${list(...ok(v.domains.frame))}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export class AppViewService {
  constructor(private readonly d: { stores: Stores; tools: Pick<ToolService, "appTool" | "callAppTool" | "allowAppDomains">; gate: Pick<ToolGate, "decideForApp">; logger: Logger }) {}

  async get(id: string): Promise<AppViewInfo> {
    const v = await this.load(id);
    const p = await this.d.stores.toolProviders.get(v.providerId);
    const allowed = p?.appDomains ?? [];
    return { id: v.id, title: v.title, from: p?.name ?? v.providerId, args: v.args, result: v.result, definition: v.definition, blocked: p ? domainsOf(v).filter((x) => !allowed.includes(x)) : [] };
  }

  async frame(id: string): Promise<{ html: string; csp: string }> {
    const v = await this.load(id);
    const p = await this.d.stores.toolProviders.get(v.providerId);
    return { html: v.html, csp: appCsp(v, p?.appDomains ?? []) };
  }

  /** この画面が宣言した先を、提供元ごとに許す */
  async allow(id: string): Promise<AppViewInfo> {
    const v = await this.load(id);
    await this.d.tools.allowAppDomains(v.providerId, domainsOf(v));
    return this.get(id);
  }

  async call(id: string, r: { name: string; args: Record<string, unknown>; confirmed?: boolean }): Promise<AppCallResult> {
    const v = await this.load(id);
    const refuse = (text: string): AppCallResult => ({ result: { content: [{ type: "text", text }], isError: true } });
    const [p, agent] = await Promise.all([this.d.stores.toolProviders.get(v.providerId), this.d.stores.agents.get(v.agentId)]);
    const binding = agent?.tools.find((b) => b.providerId === v.providerId);
    if (!p?.enabled || !binding) return refuse("この提供元の道具は、今は使えません");
    const tool = await this.d.tools.appTool(p.id, r.name);
    // 画面専用のものは Bot の一覧に出ないので、選べない。それ以外は、Bot に選んであるものだけ
    if (!tool?.app || (tool.model && !(binding.include.includes(r.name) && isExposed(p, r.name)))) return refuse("この道具は、画面からは使えません");
    const { action, reasons } = await this.d.gate.decideForApp(v.agentId, p.id, r.name, r.args, !tool.model);
    if (action === "deny") return refuse("この操作は設定で禁止されています");
    if (action === "ask" && !r.confirmed) return { confirm: { label: tool.label ?? r.name, ...(reasons?.length ? { reasons } : {}) } };
    this.d.logger.info("tool called from app view", { agentId: v.agentId, providerId: p.id, tool: r.name, confirmed: action === "ask" });
    return { result: await this.d.tools.callAppTool(p.id, r.name, r.args) };
  }

  private async load(id: string): Promise<AppView> {
    if (!id) throw invalid("ID を指定してください");
    const v = await this.d.stores.appViews.get(id);
    if (!v) throw notFound("app view", id);
    return v;
  }
}
