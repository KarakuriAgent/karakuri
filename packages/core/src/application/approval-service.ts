import { conflict, invalid, notFound } from "../domain/errors.js";
import type { ApprovalSummary, ChatMessage, RememberOption, RunEvent, ToolApproval } from "../domain/types.js";
import type { Clock, IdGenerator, Logger, Stores, ToolContext } from "../ports/index.js";
import type { EventHub } from "./event-hub.js";
import type { RunRegistry } from "./run-registry.js";

/** これを過ぎたら実行しない。待っている間、その Bot は次の仕事を始められない */
export const APPROVAL_TTL_MS = 12 * 60 * 60_000;

export interface ApprovalServiceDeps {
  stores: Stores;
  runs: RunRegistry;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
  /** 実行の外で求める承認（プラグインからの呼び出し）を知らせる先 */
  hub?: EventHub;
  /** 質問を実行中の会話に足し、その ID を返す */
  ask?: (approval: ToolApproval, text: string) => Promise<string>;
  /** その Bot の決まりに足す */
  remember?: (approval: ToolApproval, option: RememberOption) => Promise<void>;
}

export type DecidedApproval = ToolApproval & { /** 登録した内容 */ remembered?: string; /** 今回の分は決まったが、登録できなかった理由 */ rememberError?: string };

const DECIDED: Record<Exclude<ToolApproval["status"], "pending">, string> = {
  approved: "もう許可されています",
  denied: "もう拒否されています",
  questioned: "質問が送られたため、見送られています",
  expired: "期限が切れています",
  cancelled: "中断されたか、サーバーが再起動したため、取り消されています",
};

/** ユーザーの承認を待つ。待っているのはメモリの中だけで、再起動したら取り消す（勝手に実行しない） */
export class ApprovalService {
  private readonly waiters = new Map<string, (a: ToolApproval) => void>();

  constructor(private readonly d: ApprovalServiceDeps) {}

  /** 待っているもの（古い順） */
  list(): Promise<ToolApproval[]> {
    return this.d.stores.approvals.listPending();
  }

  /** 決まるまで待つ。保存できなければ例外になり、呼び出し側は実行しない */
  async request(req: Pick<ToolApproval, "agentId" | "tool" | "args" | "reasons" | "origin" | "remember" | "source">, ctx: ToolContext, summarize?: (signal: AbortSignal) => Promise<ApprovalSummary>): Promise<ToolApproval> {
    const channel = this.d.runs.getRun(ctx.runId);
    if (!req.source && (!channel || channel.isFinished)) throw new Error("実行中ではないため、承認を求められません");
    const publish = (event: RunEvent) => (req.source ? this.d.hub?.publish({ sessionId: ctx.sessionId, agentId: req.agentId, event }) : channel!.publish(event));
    const now = this.d.clock.now();
    const approval: ToolApproval = {
      id: this.d.ids.next("apr"),
      ...structuredClone(req),
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      callId: ctx.callId,
      status: "pending",
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
    };
    // 並んだ呼び出しの 1 つに質問が来ている。カードを出すと、Bot が答えられない
    if (this.d.runs.hasQuestion(ctx.runId)) return { ...approval, status: "questioned" };
    const { id } = approval;
    const summary = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const decided = new Promise<ToolApproval>((resolve) => this.waiters.set(id, resolve));
    const giveUp = (status: "expired" | "cancelled") => {
      this.settle(id, status).then(
        // 会話ごと消えていれば、記録は残っていない
        async (row) => row ?? this.waiters.get(id)?.({ ...approval, status }),
        (e) => {
          this.d.logger.warn("approval not settled", { id, error: String(e) });
          this.waiters.get(id)?.({ ...approval, status });
        },
      );
    };
    const onAbort = () => giveUp("cancelled");
    try {
      await this.d.stores.approvals.save(approval);
      this.d.runs.hold(ctx.runId);
      try {
        publish({ type: "approval.requested", runId: ctx.runId, approval });
        // カードは先に出し、要約を待たずに決められるようにする
        void summarize?.(summary.signal)
          .catch((e): ApprovalSummary => ({ error: (e as Error)?.message || String(e) }))
          .then(async (s) => {
            const row = summary.signal.aborted ? null : await this.d.stores.approvals.summarize(id, s);
            if (row) publish({ type: "approval.updated", runId: ctx.runId, approval: row });
          })
          .catch((e) => this.d.logger.warn("approval summary not saved", { id, error: String(e) }));
        timer = setTimeout(() => giveUp("expired"), APPROVAL_TTL_MS);
        ctx.signal?.addEventListener("abort", onAbort, { once: true });
        if (ctx.signal?.aborted) onAbort();
        if (this.d.runs.hasQuestion(ctx.runId)) await this.settle(id, "questioned"); // 保存している間に質問が来た
        const result = await decided;
        publish({ type: "approval.resolved", runId: ctx.runId, approval: result });
        return result;
      } finally {
        this.d.runs.resume(ctx.runId);
      }
    } finally {
      summary.abort();
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onAbort);
      this.waiters.delete(id);
    }
  }

  /** remember は ToolApproval.remember の番号。先に今回の分を決め、決められたときだけ登録する */
  async decide(id: string, decision: "approve" | "deny", o: { note?: string; remember?: number } = {}): Promise<DecidedApproval> {
    const cur = await this.waiting(id);
    const option = o.remember === undefined ? undefined : cur.remember?.[decision === "approve" ? "allow" : "deny"][o.remember];
    if (o.remember !== undefined && !option) throw invalid("その登録の候補はありません");
    const row = await this.settle(id, decision === "approve" ? "approved" : "denied", o.note?.trim() || undefined);
    if (!row) throw await this.lost(id);
    if (!option) return row;
    try {
      if (!this.d.remember) throw new Error("登録できません");
      await this.d.remember(row, option);
      return { ...row, remembered: option.label };
    } catch (e) {
      this.d.logger.warn("approval not remembered", { id, error: String(e) });
      return { ...row, rememberError: (e as Error)?.message || String(e) };
    }
  }

  /** 実行せずに、Bot に質問する。並んで待っているものも、残ると Bot が答えられないので見送る */
  async question(id: string, text: string): Promise<ToolApproval> {
    const cur = await this.waiting(id);
    if (!this.d.ask || cur.source) throw conflict("質問を送れません");
    // 先に記録だけを変え、質問が会話に入る用意ができてから道具を起こす
    const first = await this.record(id, "questioned");
    if (!first) throw await this.lost(id);
    const rows = [first];
    const take = async () => {
      for (const a of await this.list()) if (a.runId === cur.runId) rows.push(...[await this.record(a.id, "questioned")].flatMap((r) => r ?? []));
    };
    try {
      await take();
      const inputId = await this.d.ask(first, text);
      this.d.runs.setQuestion(cur.runId, inputId);
      await take(); // 送っている間に増えたもの
    } catch (e) {
      for (const r of rows) this.waiters.get(r.id)?.({ ...r, status: "cancelled" });
      throw e;
    }
    for (const r of rows) this.waiters.get(r.id)?.(r);
    return first;
  }

  private async waiting(id: string): Promise<ToolApproval> {
    const cur = await this.d.stores.approvals.get(id);
    if (!cur) throw notFound("approval", id);
    if (cur.status !== "pending") throw conflict(DECIDED[cur.status]);
    if (this.waiters.has(id)) return cur;
    await this.settle(id, "cancelled");
    throw conflict(DECIDED.cancelled);
  }

  /** ほかの端末が先に決めた */
  private async lost(id: string): Promise<Error> {
    const now = await this.d.stores.approvals.get(id);
    return conflict(now && now.status !== "pending" ? DECIDED[now.status] : DECIDED.cancelled);
  }

  /**
   * 起動時に、順番待ちを再開する前に呼ぶ。待っていたものは実行せずに取り消し、そのことを会話に残す。
   * 並んで呼ばれた道具の結果は、全部そろうまで保存されない。終わったものをやり直さないよう、それも書く。
   */
  async recover(): Promise<void> {
    const rows = await this.list();
    for (const row of rows) {
      if (row.source) {
        await this.settle(row.id, "cancelled");
        continue;
      }
      const messages = await this.d.stores.messages.listBySession(row.sessionId);
      const at = messages.findLastIndex((m) => m.meta.runId === row.runId && m.role === "assistant" && m.parts.some((p) => p.type === "toolCall" && p.callId === row.callId));
      const done = new Set(messages.slice(at + 1).flatMap((m) => m.parts.flatMap((p) => (p.type === "toolResult" ? [p.callId] : []))));
      const calls = (messages[at]?.parts ?? []).flatMap((p) => (p.type === "toolCall" && !done.has(p.callId) ? [p] : []));
      const createdAt = this.d.clock.now().toISOString();
      // 書いてから取り消す。途中でまた落ちても、次の起動でやり直せる
      await this.d.stores.messages.append(
        calls.map((c): ChatMessage => {
          const waiting = rows.some((r) => r.runId === row.runId && r.callId === c.callId);
          const text = waiting ? "承認を待っている間にサーバーが再起動したため、実行していません" : "サーバーが再起動したため、結果が分かりません。実行済みの可能性があります";
          return {
            id: this.d.ids.next("msg"),
            sessionId: row.sessionId,
            role: "tool",
            parts: [{ type: "toolResult", callId: c.callId, name: c.name, isError: true, content: [{ type: "text", text }], ...(waiting ? { approval: { status: "cancelled" } } : {}) }],
            meta: { runId: row.runId },
            createdAt,
          };
        }),
      );
      await this.settle(row.id, "cancelled");
    }
    if (rows.length) this.d.logger.info("pending approvals cancelled", { count: rows.length });
  }

  /** 待っているときだけ書き換え、待っている道具を起こす。先に決まっていたら undefined */
  private async settle(id: string, status: Exclude<ToolApproval["status"], "pending">, note?: string): Promise<ToolApproval | undefined> {
    const row = await this.record(id, status, note);
    if (row) this.waiters.get(id)?.(row);
    return row;
  }

  private async record(id: string, status: Exclude<ToolApproval["status"], "pending">, note?: string): Promise<ToolApproval | undefined> {
    return (await this.d.stores.approvals.settle(id, { status, decidedAt: this.d.clock.now().toISOString(), ...(note ? { note } : {}) })) ?? undefined;
  }
}
