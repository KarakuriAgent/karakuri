// プラグインからの道具の呼び出し。Bot の設定は使わず、プラグインごとに決めた権限で動かす
import { invalid, notFound } from "../domain/errors.js";
import type { RememberChange, RememberOption, ToolAction, ToolPolicy } from "../domain/types.js";
import type { Clock, IdGenerator, Logger, Stores, ToolContext, ToolResult, ToolSpec } from "../ports/index.js";
import { MAX_PREVIOUS_CALLS, type ApprovalJudge, type PluginSubject, type PreviousCall } from "./approval-judge.js";
import type { ApprovalService } from "./approval-service.js";
import type { EventHub } from "./event-hub.js";
import type { RunRegistry } from "./run-registry.js";
import type { GateResult } from "./tool-gate.js";
import { refuse } from "./tool-gate.js";
import { applyAssessment, decideToolAction } from "./tool-policy.js";
import { ToolRunner } from "./tool-runner.js";
import type { PluginToolEntry, ToolService } from "./tool-service.js";

/** 結果の長さを決めるためのコンテキスト長。相手のモデルの長さは分からない */
const WINDOW = 100_000;
/** 取りに来なかった結果を持っておく長さ */
const KEEP_MS = 24 * 60 * 60_000;
/** 終わっていないものの上限。1 プラグインにつき */
const MAX_OPEN = 20;
const DEFAULT_WAIT_MS = 20_000;
const MAX_WAIT_MS = 120_000;

/** 呼ばれるたびに読み直す、そのプラグインの設定 */
export interface PluginToolAccess {
  name: string;
  /** 道具の名前（モデルに見せるもの）ごと。なければ「承認が必要」 */
  policies: Record<string, ToolPolicy>;
  judge?: { modelId?: string; guide?: string };
  allowedBots: ReadonlySet<string>;
}

export interface PluginToolInfo {
  name: string;
  label?: string;
  /** 提供元の名前 */
  provider: string;
  description: string;
  inputSchema: Record<string, unknown>;
  unavailable?: string;
}

export type PluginToolOutcome =
  | { status: "done"; content: ToolResult["content"]; isError?: boolean }
  | { status: "pending"; callId: string; reason: "approval" | "running" }
  | { status: "refused"; reason: string };

export interface PluginToolCall {
  tool: string;
  args: unknown;
  /** 承認が要るときに、カードを出す Bot */
  approvalBotId?: string;
  /** すぐに終わらない道具を、ここまで待つ。承認が要るときは待たない */
  waitMs?: number;
}

interface Call {
  pluginId: string;
  ac: AbortController;
  waiting: boolean;
  /** 承認を求めたか */
  asked: boolean;
  /** 承認待ちになったら起こす */
  asking: Promise<void>;
  done: Promise<PluginToolOutcome>;
  outcome?: PluginToolOutcome;
  finishedAt?: number;
}

export interface PluginToolServiceDeps {
  stores: Stores;
  tools: ToolService;
  approvals: ApprovalService;
  judge: ApprovalJudge;
  runs: RunRegistry;
  hub: EventHub;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
  /** 止まっているか、道具を呼ぶ権限がなければ undefined */
  access(pluginId: string): PluginToolAccess | undefined;
  /** Bot の会話。まだなければ作る */
  chatOf(agentId: string): Promise<{ id: string }>;
}

export class PluginToolService {
  private readonly calls = new Map<string, Call>();
  private readonly previous = new Map<string, PreviousCall[]>();
  /** 承認を待っている会話 */
  private readonly bySession = new Map<string, Set<AbortController>>();

  constructor(private readonly d: PluginToolServiceDeps) {}

  /** 会話ごと消えた承認は、だれも決められない。待っている呼び出しを止める */
  start(signal: AbortSignal = new AbortController().signal): void {
    const events = this.d.hub.subscribe(signal);
    void (async () => {
      for await (const { event } of events) if (event.type === "chat.reset" || event.type === "session.deleted") this.bySession.get(event.sessionId)?.forEach((ac) => ac.abort());
    })().catch((e) => this.d.logger.warn("plugin tool events stopped", { error: String(e) }));
  }

  async list(): Promise<PluginToolInfo[]> {
    return (await this.d.tools.forPlugins()).map(({ def, name, provider, unavailable }) => ({
      name,
      ...(def.label ? { label: def.label } : {}),
      provider: provider.name,
      description: def.description,
      inputSchema: def.inputSchema,
      ...(unavailable ? { unavailable } : {}),
    }));
  }

  async call(pluginId: string, input: PluginToolCall): Promise<PluginToolOutcome> {
    this.gc();
    const no = (reason: string): PluginToolOutcome => ({ status: "refused", reason });
    const entry = await this.entry(input.tool);
    if (!entry) return no("この道具は今は使えません");
    if (entry.unavailable) return no(entry.unavailable);
    if ([...this.calls.values()].filter((c) => c.pluginId === pluginId && !c.outcome).length >= MAX_OPEN) return no("終わっていない呼び出しが多すぎます。前のものが終わってから呼んでください");

    const callId = this.d.ids.next("ptc");
    let ask = () => {};
    const asking = new Promise<void>((r) => (ask = r));
    const c: Call = { pluginId, ac: new AbortController(), waiting: false, asked: false, asking, done: undefined as never };
    c.done = this.run(callId, c, entry, structuredClone(input.args ?? {}), input.approvalBotId, () => {
      c.waiting = c.asked = true;
      ask();
    }).catch((e): PluginToolOutcome => {
      this.d.logger.error("plugin tool call failed", { pluginId, tool: input.tool, error: String(e) });
      return no("決まりを確かめられなかったため、実行していません");
    });
    void c.done.then((o) => {
      c.outcome = o;
      c.waiting = false;
      c.finishedAt = Date.now();
    });
    this.calls.set(callId, c);
    return this.settled(callId, c, input.waitMs, false);
  }

  /** 後から結果を取りに来る。渡した後も、しばらくは同じものを返す */
  async result(pluginId: string, callId: string, waitMs = 0): Promise<PluginToolOutcome> {
    this.gc();
    const c = this.calls.get(callId);
    if (!c || c.pluginId !== pluginId) throw notFound("tool call", callId);
    return this.settled(callId, c, waitMs, c.asked);
  }

  /** プラグインを止めた。待っているものは取り消す */
  stop(pluginId: string): void {
    for (const [id, c] of this.calls) {
      if (c.pluginId !== pluginId) continue;
      c.ac.abort();
      this.calls.delete(id);
    }
    this.previous.delete(pluginId);
  }

  private async settled(callId: string, c: Call, waitMs = DEFAULT_WAIT_MS, asked: boolean): Promise<PluginToolOutcome> {
    if (c.outcome) return c.outcome;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((r) => (timer = setTimeout(r, Math.min(Math.max(0, waitMs), MAX_WAIT_MS))));
    try {
      const r = await Promise.race([c.done, late, ...(asked ? [] : [c.asking])]);
      return r ?? { status: "pending", callId, reason: c.waiting ? "approval" : "running" };
    } finally {
      clearTimeout(timer);
    }
  }

  private async run(callId: string, c: Call, entry: PluginToolEntry, args: unknown, botId: string | undefined, asking: () => void): Promise<PluginToolOutcome> {
    const { pluginId } = c;
    const before = this.previous.get(pluginId) ?? [];
    this.previous.set(pluginId, [...before, { tool: entry.name, args }].slice(-MAX_PREVIOUS_CALLS));
    let refused: string | undefined;
    const gate = async (spec: ToolSpec, checked: unknown, ctx: ToolContext): Promise<GateResult> => {
      const r = await this.check(pluginId, entry, spec, checked, before, botId, asking, ctx);
      c.waiting = false;
      if (!r.ok) refused = r.text;
      return r;
    };
    // 全文やファイルは、会話がないので残さない
    const outputs = { save: async () => {}, get: async () => null } as unknown as Stores["toolOutputs"];
    const runner = new ToolRunner({ outputs, ids: this.d.ids, clock: this.d.clock, logger: this.d.logger }, WINDOW, gate);
    const r = await runner.wrap(this.d.tools.pluginSpec(entry, pluginId)).execute(args, { runId: callId, callId, sessionId: `plugin:${pluginId}`, signal: c.ac.signal });
    return refused !== undefined ? { status: "refused", reason: refused } : { status: "done", content: r.content, ...(r.isError ? { isError: true } : {}) };
  }

  private async check(pluginId: string, entry: PluginToolEntry, spec: ToolSpec, args: unknown, previous: PreviousCall[], botId: string | undefined, asking: () => void, ctx: ToolContext): Promise<GateResult> {
    let now = await this.action(pluginId, entry.name, args);
    if (!now) return { ok: false, text: "この道具は今は使えません" };
    const judge = await this.subject(pluginId);
    if (now.action === "auto") {
      const v = judge && (await this.d.judge.judgePlugin(judge, spec, args, previous, ctx.signal));
      if (ctx.signal?.aborted) return refuse({ status: "cancelled" });
      now = (await this.action(pluginId, entry.name, args)) ?? { action: "deny" };
      if (now.action === "auto") {
        if (v?.allow) return { ok: true, mark: { status: "auto-approved", note: v.reason } };
        // 判定の材料が少ないので、拒否で終わらせずにユーザーに聞く
        now = { action: "ask", reasons: [v ? `自動では許可できなかった操作（${v.reason}）` : "自動判定のモデルが決まっていない操作"] };
      }
    }
    if (now.action === "deny") return refuse({ status: "blocked" });
    if (now.action === "allow") return { ok: true };

    const access = this.d.access(pluginId)!;
    const bot = botId && access.allowedBots.has(botId) ? await this.d.stores.agents.get(botId) : null;
    const session = bot?.kind === "bot" ? await this.d.chatOf(bot.id) : undefined;
    if (!bot || !session) return { ok: false, text: "承認が必要ですが、承認を出す Bot が決まっていないため、実行していません。karakuri の設定で選んでもらってください" };

    const { ac, forget } = this.track(session.id, ctx.signal);
    try {
      const pending = this.d.approvals.request(
        {
          agentId: bot.id,
          tool: spec.name,
          args,
          origin: spec.origin,
          source: { pluginId, name: access.name },
          ...(now.reasons?.length ? { reasons: now.reasons } : {}),
          remember: await this.options(pluginId, entry.name, args),
        },
        { ...ctx, sessionId: session.id, signal: ac.signal },
        async (signal) => (judge ? this.d.judge.explainPlugin(judge, spec, args, previous, now?.reasons, signal) : { error: "自動判定のモデルが決まっていません" }),
      );
      asking();
      const a = await pending;
      const mark = { status: a.status === "pending" ? ("cancelled" as const) : a.status, ...(a.note ? { note: a.note } : {}) };
      if (mark.status !== "approved") return refuse(mark);
      if (((await this.action(pluginId, entry.name, args)) ?? { action: "deny" }).action === "deny") return refuse({ status: "blocked" });
      return { ok: true, mark };
    } finally {
      forget();
    }
  }

  private track(sessionId: string, outer?: AbortSignal) {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (outer?.aborted) ac.abort();
    outer?.addEventListener("abort", onAbort, { once: true });
    const set = this.bySession.get(sessionId) ?? new Set();
    this.bySession.set(sessionId, set.add(ac));
    return {
      ac,
      forget: () => {
        outer?.removeEventListener("abort", onAbort);
        set.delete(ac);
        if (!set.size) this.bySession.delete(sessionId);
      },
    };
  }

  private async entry(tool: string): Promise<PluginToolEntry | undefined> {
    return (await this.d.tools.forPlugins()).find((e) => e.name === tool);
  }

  /** 呼ばれた時点の設定で決める。使えなければ undefined */
  private async action(pluginId: string, tool: string, args: unknown, override?: ToolPolicy): Promise<{ action: ToolAction; reasons?: string[] } | undefined> {
    const access = this.d.access(pluginId);
    const e = access && (await this.entry(tool));
    if (!e || e.unavailable) return undefined;
    const { provider, def } = e;
    const own = <T>(r: Record<string, T> | undefined, k: string) => (r && Object.hasOwn(r, k) ? r[k] : undefined);
    // 共通の「許可」は引き継がない。共通の禁止は破れない
    const action = decideToolAction({ defaultAction: def.defaultAction, common: own(provider.policies, def.name), bot: override ?? own(access.policies, tool) ?? { action: "ask", rules: [] } }, args);
    const a = action === "deny" ? undefined : this.d.tools.assess(provider.kind, def.name, args, {});
    // 道具の側の「そのまま通してよい」は、Bot 向けの判断なので使わない
    return { action: applyAssessment(action, a && { ...a, allow: false }), reasons: a?.reasons };
  }

  private async subject(pluginId: string): Promise<PluginSubject | undefined> {
    const access = this.d.access(pluginId);
    const modelId = access?.judge?.modelId ?? (await this.d.stores.settings.get()).approvalJudge?.modelId;
    if (!access || !modelId) return undefined;
    // 自分に道具を任せているモデルに、判定はさせない
    const model = await this.d.stores.models.get(modelId);
    if (model && (await this.d.stores.providers.get(model.providerId))?.toolsBy === pluginId) return undefined;
    const mine: { sessionId: string; runId: string }[] = [];
    for (const r of this.d.runs.running()) if ((await this.d.stores.providers.get(r.providerId))?.toolsBy === pluginId) mine.push({ sessionId: r.sessionId, runId: r.runId });
    return { pluginId, name: access.name, modelId, ...(access.judge?.guide ? { guide: access.judge.guide } : {}), ...(mine.length === 1 ? { run: mine[0]! } : {}) };
  }

  private async options(pluginId: string, tool: string, args: unknown): Promise<{ allow: RememberOption[]; deny: RememberOption[] }> {
    const of = async (action: "allow" | "deny"): Promise<RememberOption[]> => {
      const next = pluginPolicyAfter(this.d.access(pluginId)?.policies[tool], action);
      return (await this.action(pluginId, tool, args, next))?.action === action ? [{ label: next.rules.length ? "この道具すべて（設定済みの条件に当てはまるものを除く）" : "この道具すべて", change: { policy: action } }] : [];
    };
    return { allow: await of("allow"), deny: await of("deny") };
  }

  private gc(): void {
    for (const [id, c] of this.calls) if (c.finishedAt && Date.now() - c.finishedAt > KEEP_MS) this.calls.delete(id);
  }
}

/** 「今後も」を選んだ後の決まり。条件は残す */
export function pluginPolicyAfter(cur: ToolPolicy | undefined, action: "allow" | "deny"): ToolPolicy {
  return { action, rules: cur?.rules ?? [] };
}

/** 承認のカードで選んだ「今後も」の中身 */
export function rememberedAction(change: RememberChange): "allow" | "deny" {
  if (!("policy" in change) || (change.policy !== "allow" && change.policy !== "deny")) throw invalid("この道具には登録できません");
  return change.policy;
}
