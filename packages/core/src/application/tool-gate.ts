// 道具を実行する直前の関門。決まりを見て、そのまま通す・AI に聞く・ユーザーに聞く・止める
import type { ApprovalMark, RememberOption, ToolAction, ToolApproval, ToolBinding, ToolProviderConfig } from "../domain/types.js";
import type { Logger, Stores, ToolContext, ToolSpec } from "../ports/index.js";
import type { ApprovalJudge } from "./approval-judge.js";
import { APPROVAL_TTL_MS, type ApprovalService } from "./approval-service.js";
import { applyAssessment, decideToolAction } from "./tool-policy.js";
import { isExposed, type ToolService } from "./tool-service.js";

export type GateResult = { ok: true; mark?: ApprovalMark } | { ok: false; text: string; mark?: ApprovalMark };
export type GateCheck = (spec: ToolSpec, args: unknown, ctx: ToolContext) => Promise<GateResult>;

const DENY: { action: ToolAction; reasons?: string[] } = { action: "deny" };
const NO_DETOUR = "別の方法で同じことをしないでください";
const because = (note?: string) => (note ? `（理由：${note}）` : "");

export const refuse = (mark: ApprovalMark): GateResult => {
  const text = {
    blocked: "この操作は設定で禁止されています。別の方法で同じことをせず、できなかったことをユーザーに伝えてください",
    denied: `ユーザーが拒否したため、実行していません。${because(mark.note)}${NO_DETOUR}`,
    "auto-denied": `自動判定で許可されなかったため、実行していません。${because(mark.note)}別の方法で同じことをせず、必要なら、何をしてよいかをユーザーに具体的に書いてもらってください`,
    questioned: "ユーザーから質問があるため、実行していません。次のメッセージに答えてください。ユーザーが実行を求めるまで、呼び直さないでください",
    expired: `${APPROVAL_TTL_MS / 3600_000} 時間以内に承認されなかったため、実行していません`,
    cancelled: "中断したため、実行していません",
    approved: "",
    "auto-approved": "",
  }[mark.status];
  return { ok: false, text, mark };
};

export interface ToolGateDeps {
  stores: Stores;
  approvals: ApprovalService;
  judge: ApprovalJudge;
  tools: Pick<ToolService, "assess" | "rememberOptions" | "applyChange">;
  logger: Logger;
}

export class ToolGate {
  constructor(private readonly d: ToolGateDeps) {}

  /** 1 回の実行につき 1 つ作る（ここまでの呼び出しを覚えるため） */
  open(agentId: string): GateCheck {
    const calls: { tool: string; args: unknown }[] = [];
    return async (spec, args, ctx) => {
      const previous = [...calls];
      calls.push({ tool: spec.name, args });
      // core が自分で足す道具（message_agent など）は、それぞれが範囲を確かめている
      if (!spec.origin) return { ok: true };
      try {
        return await this.check(agentId, spec, args, previous, ctx);
      } catch (e) {
        this.d.logger.error("tool gate failed", { agentId, tool: spec.name, error: String(e) });
        return refuse({ status: "blocked", note: "決まりを確かめられませんでした" });
      }
    };
  }

  private async check(agentId: string, spec: ToolSpec, args: unknown, previous: { tool: string; args: unknown }[], ctx: ToolContext): Promise<GateResult> {
    const first = await this.action(agentId, spec, args);
    if (!first) return { ok: false, text: "この道具は今は使えません" };
    let { action, reasons } = first;
    let mark: ApprovalMark | undefined;
    if (action === "auto") {
      const agent = await this.d.stores.agents.get(agentId);
      const v = await this.d.judge.judge(agent!, spec, args, previous, ctx);
      if (ctx.signal?.aborted) return refuse({ status: "cancelled" });
      if (!v.allow) return refuse({ status: "auto-denied", note: v.reason });
      mark = { status: "auto-approved", note: v.reason };
      // 判定の間に厳しくなっていれば、それに従う
      ({ action, reasons } = (await this.action(agentId, spec, args)) ?? DENY);
    }
    if (action === "deny") return refuse({ status: "blocked" });
    if (action !== "ask") return { ok: true, ...(mark ? { mark } : {}) };

    const agent = (await this.d.stores.agents.get(agentId))!;
    const a = await this.d.approvals.request(
      { agentId, tool: spec.name, args, origin: spec.origin, ...(reasons?.length ? { reasons } : {}), remember: await this.options(agentId, spec, args) },
      ctx,
      (signal) => this.d.judge.explain(agent, spec, args, previous, reasons, { ...ctx, signal }),
    );
    mark = { status: a.status === "pending" ? "cancelled" : a.status, ...(a.note ? { note: a.note } : {}) };
    if (mark.status !== "approved") return refuse(mark);
    if (((await this.action(agentId, spec, args)) ?? DENY).action === "deny") return refuse({ status: "blocked" });
    return { ok: true, mark };
  }

  /** サーバーの画面からの呼び出し。会話の流れがなく AI には判定できないので、自動判定はユーザーに聞く。hidden は Bot に見えない道具 */
  async decideForApp(agentId: string, providerId: string, tool: string, args: unknown, hidden: boolean): Promise<{ action: ToolAction; reasons?: string[] }> {
    const r = (await this.action(agentId, { origin: { providerId, tool } }, args, hidden)) ?? DENY;
    return r.action === "auto" ? { ...r, action: "ask" } : r;
  }

  /** 予定のスクリプト。承認は登録のときに済んでいるので、禁止だけを見る */
  async denied(agentId: string, providerId: string, tool: string, args: unknown): Promise<boolean> {
    return ((await this.action(agentId, { origin: { providerId, tool } }, args)) ?? DENY).action === "deny";
  }

  /** 呼ばれた時点の設定で決める。提供元が使えなければ undefined */
  private async action(agentId: string, spec: Pick<ToolSpec, "origin">, args: unknown, hidden = false): Promise<{ action: ToolAction; reasons?: string[] } | undefined> {
    const { providerId, tool } = spec.origin!;
    const [provider, agent] = await Promise.all([this.d.stores.toolProviders.get(providerId), this.d.stores.agents.get(agentId)]);
    if (!provider?.enabled || !(hidden || isExposed(provider, tool)) || !agent) return undefined;
    return this.decide(provider, agent.tools.find((b) => b.providerId === providerId), tool, args);
  }

  private decide(provider: ToolProviderConfig, binding: ToolBinding | undefined, tool: string, args: unknown): { action: ToolAction; reasons?: string[] } {
    const own = <T>(r: Record<string, T> | undefined) => (r && Object.hasOwn(r, tool) ? r[tool] : undefined);
    const action = decideToolAction(
      {
        defaultAction: provider.tools.find((t) => t.name === tool)?.defaultAction,
        common: own(provider.policies),
        bot: own(binding?.policies),
      },
      args,
    );
    const a = action === "deny" ? undefined : this.d.tools.assess(provider.kind, tool, args, binding?.settings ?? {});
    return { action: applyAssessment(action, a), reasons: a?.reasons };
  }

  /** 「今後許可・今後拒否」の候補。登録しても同じ呼び出しが思ったとおりにならないものは出さない */
  private async options(agentId: string, spec: ToolSpec, args: unknown): Promise<ToolApproval["remember"]> {
    const { providerId, tool } = spec.origin!;
    const [provider, agent] = await Promise.all([this.d.stores.toolProviders.get(providerId), this.d.stores.agents.get(agentId)]);
    const binding = agent?.tools.find((b) => b.providerId === providerId);
    if (!provider || !binding) return { allow: [], deny: [] };
    try {
      const all = this.d.tools.rememberOptions(provider, binding, tool, args);
      const works = (want: ToolAction) => (o: RememberOption) => this.decide(provider, this.d.tools.applyChange(provider, binding, tool, o.change), tool, args).action === want;
      return { allow: all.allow.filter(works("allow")), deny: all.deny.filter(works("deny")) };
    } catch (e) {
      this.d.logger.warn("approval options failed", { agentId, tool: spec.name, error: String(e) });
      return { allow: [], deny: [] };
    }
  }
}
