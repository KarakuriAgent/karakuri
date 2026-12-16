import { conflict, notFound } from "../domain/errors.js";
import type { ChatMessage, ToolApproval } from "../domain/types.js";
import type { Clock, IdGenerator, Logger, Stores, ToolContext } from "../ports/index.js";
import type { RunRegistry } from "./run-registry.js";

/** これを過ぎたら実行しない。待っている間、その Bot は次の仕事を始められない */
export const APPROVAL_TTL_MS = 12 * 60 * 60_000;

export interface ApprovalServiceDeps {
  stores: Stores;
  runs: RunRegistry;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

const DECIDED: Record<Exclude<ToolApproval["status"], "pending">, string> = {
  approved: "もう許可されています",
  denied: "もう拒否されています",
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
  async request(req: Pick<ToolApproval, "agentId" | "tool" | "args" | "reasons">, ctx: ToolContext): Promise<ToolApproval> {
    const channel = this.d.runs.getRun(ctx.runId);
    if (!channel || channel.isFinished) throw new Error("実行中ではないため、承認を求められません");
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
    const { id } = approval;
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
        channel.publish({ type: "approval.requested", runId: ctx.runId, approval });
        timer = setTimeout(() => giveUp("expired"), APPROVAL_TTL_MS);
        ctx.signal?.addEventListener("abort", onAbort, { once: true });
        if (ctx.signal?.aborted) onAbort();
        const result = await decided;
        channel.publish({ type: "approval.resolved", runId: ctx.runId, approval: result });
        return result;
      } finally {
        this.d.runs.resume(ctx.runId);
      }
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onAbort);
      this.waiters.delete(id);
    }
  }

  async decide(id: string, decision: "approve" | "deny", note?: string): Promise<ToolApproval> {
    const cur = await this.d.stores.approvals.get(id);
    if (!cur) throw notFound("approval", id);
    if (cur.status !== "pending") throw conflict(DECIDED[cur.status]);
    if (!this.waiters.has(id)) {
      await this.settle(id, "cancelled");
      throw conflict(DECIDED.cancelled);
    }
    const row = await this.settle(id, decision === "approve" ? "approved" : "denied", note?.trim() || undefined);
    if (row) return row;
    const now = await this.d.stores.approvals.get(id); // ほかの端末が先に決めた
    throw conflict(now && now.status !== "pending" ? DECIDED[now.status] : DECIDED.cancelled);
  }

  /**
   * 起動時に、順番待ちを再開する前に呼ぶ。待っていたものは実行せずに取り消し、そのことを会話に残す。
   * 並んで呼ばれた道具の結果は、全部そろうまで保存されない。終わったものをやり直さないよう、それも書く。
   */
  async recover(): Promise<void> {
    const rows = await this.list();
    for (const row of rows) {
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
    const row = await this.d.stores.approvals.settle(id, { status, decidedAt: this.d.clock.now().toISOString(), ...(note ? { note } : {}) });
    if (row) this.waiters.get(id)?.(row);
    return row ?? undefined;
  }
}
