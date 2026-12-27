import { conflict, invalid, notFound } from "../domain/errors.js";
import type { ChatMessage, QuestionAnswer, QuestionRecord, RunEvent, QuestionField, QuestionRequest, ToolQuestion } from "../domain/types.js";
import type { Clock, IdGenerator, Logger, Stores } from "../ports/index.js";
import { isLoopback } from "../util/loopback.js";
import { openQuestion, questionNote, questionRecord, recordedAnswers } from "../util/question-record.js";
import { APPROVAL_TTL_MS } from "./approval-service.js";
import type { EventHub } from "./event-hub.js";
import type { RunRegistry } from "./run-registry.js";

const MAX_VALUE_CHARS = 20_000;

export interface QuestionServiceDeps {
  runs: RunRegistry;
  stores: Pick<Stores, "sessions" | "messages" | "approvals" | "openQuestions">;
  hub: EventHub;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

type From = Pick<ToolQuestion, "agentId" | "sessionId" | "runId" | "callId" | "providerId" | "from" | "background">;

/**
 * 道具の途中で、ユーザーに質問して答えを待つ。
 * 答えには個人の情報が入るので、入力した内容はメモリにだけ置き、DB にもイベントにもログにも載せない。
 * 質問の文と結果（選択肢から選んだものを含む）は、道具の結果に残す。
 */
export class QuestionService {
  private readonly waiting = new Map<string, { q: ToolQuestion; resolve(a: QuestionAnswer): void }>();

  constructor(private readonly d: QuestionServiceDeps) {}

  /** 待っているもの（古い順） */
  list(): ToolQuestion[] {
    return [...this.waiting.values()].map((w) => w.q);
  }

  /** 答えか、中断・期限切れ（cancel）まで待つ。onShown には、ユーザーに出した質問の記録を渡す（結果が決まると書き換わる） */
  async ask(from: From, request: QuestionRequest, signal?: AbortSignal, onShown?: (r: QuestionRecord) => void): Promise<QuestionAnswer> {
    const { runs } = this.d;
    let publish: (e: RunEvent) => void;
    if (from.background) {
      if (!(await this.d.stores.sessions.get(from.sessionId))) return { action: "cancel" };
      publish = (event) => this.d.hub.publish({ sessionId: from.sessionId, agentId: from.agentId, event });
    } else {
      const channel = runs.getRun(from.runId);
      // 並んだ承認のカードから質問が来ていれば、ここで止まると Bot が答えられない
      if (!channel || channel.isFinished || runs.hasQuestion(from.runId)) return { action: "cancel" };
      publish = (e) => channel.publish(e);
    }
    if (signal?.aborted) return { action: "cancel" };
    if (request.type === "url" && !safeUrl(request.url)) return { action: "cancel" };
    const now = this.d.clock.now();
    const q: ToolQuestion = {
      id: this.d.ids.next("qst"),
      ...from,
      request: structuredClone(request),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
    };
    const { runId } = from;
    const record = questionRecord(from.from, request, q.createdAt);
    onShown?.(record);
    // 残せなくても質問は続ける。裏の処理は、再起動しても待ち直すので要らない
    const { openQuestions } = this.d.stores;
    const warn = (e: unknown) => this.d.logger.warn("open question not saved", { id: q.id, error: String(e) });
    const saved = from.background ? undefined : openQuestions.upsert(openQuestion(q, record)).catch(warn);
    let cancel = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!from.background) runs.hold(runId);
    try {
      const a = await new Promise<QuestionAnswer>((resolve) => {
        cancel = () => resolve({ action: "cancel" });
        this.waiting.set(q.id, { q, resolve });
        timer = setTimeout(() => {
          record.result = "expired";
          cancel();
        }, APPROVAL_TTL_MS);
        signal?.addEventListener("abort", cancel, { once: true });
        publish({ type: "question.asked", runId, question: q });
      });
      if (a.action !== "cancel") record.result = a.action === "accept" ? "answered" : "declined";
      const answers = recordedAnswers(request, a);
      if (answers) record.answers = answers;
      return a;
    } finally {
      record.endedAt = this.d.clock.now().toISOString();
      void saved?.then(() => openQuestions.delete(q.id)).catch(warn);
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      this.waiting.delete(q.id);
      if (!from.background) runs.resume(runId);
      publish({ type: "question.resolved", runId, questionId: q.id });
    }
  }

  answer(id: string, a: { action: "accept" | "decline"; values?: Record<string, unknown> }): void {
    const w = this.waiting.get(id);
    if (!w) throw id.startsWith("qst_") ? conflict("この質問は、もう終わっています") : notFound("question", id);
    if (a.action === "decline") return this.settle(id, { action: "decline" });
    const { request } = w.q;
    this.settle(id, { action: "accept", ...(request.type === "form" ? { values: checkValues(request.fields, a.values ?? {}) } : {}) });
  }

  /**
   * 起動時に、順番待ちと承認の後始末より前に呼ぶ。答えを待ったまま止まった呼び出しに、質問の記録を付けた結果を足す。
   * 一緒に呼ばれたものも結果が残っていないので足す。承認を待っていたものは、ApprovalService.recover に任せる。
   */
  async recover(): Promise<void> {
    const { stores, ids, clock, logger } = this.d;
    const rows = await stores.openQuestions.list();
    const approvals = rows.length ? await stores.approvals.listPending() : [];
    for (const row of rows) {
      const messages = await stores.messages.listBySession(row.sessionId);
      const at = messages.findLastIndex((m) => m.meta.runId === row.runId && m.role === "assistant" && m.parts.some((p) => p.type === "toolCall" && p.callId === row.callId));
      const done = new Set(messages.slice(at + 1).flatMap((m) => m.parts.flatMap((p) => (p.type === "toolResult" ? [p.callId] : []))));
      const calls = (messages[at]?.parts ?? []).flatMap((p) => (p.type === "toolCall" && !done.has(p.callId) && !approvals.some((a) => a.runId === row.runId && a.callId === p.callId) ? [p] : []));
      const createdAt = clock.now().toISOString();
      // 書いてから消す。途中でまた落ちても、次の起動でやり直せる
      await stores.messages.append(
        calls.map((c): ChatMessage => {
          const asked = rows.filter((r) => r.sessionId === row.sessionId && r.runId === row.runId && r.callId === c.callId).map((r) => r.record);
          const text = asked.length ? "ユーザーの答えを待っている間にサーバーが再起動したため、結果を受け取れませんでした" : "サーバーが再起動したため、結果が分かりません。実行済みの可能性があります";
          return {
            id: ids.next("msg"),
            sessionId: row.sessionId,
            role: "tool",
            parts: [{ type: "toolResult", callId: c.callId, name: c.name, isError: true, content: [{ type: "text", text: asked.length ? `${text}\n${questionNote(asked)}` : text }], ...(asked.length ? { asked } : {}) }],
            meta: { runId: row.runId },
            createdAt,
          };
        }),
      );
      await stores.openQuestions.delete(row.id);
    }
    if (rows.length) logger.info("open questions cancelled", { count: rows.length });
  }

  private settle(id: string, a: QuestionAnswer): void {
    const w = this.waiting.get(id);
    this.waiting.delete(id); // 2 回目の答えを受け付けない
    w?.resolve(a);
  }
}

export function safeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return !u.username && !u.password && (u.protocol === "https:" || (u.protocol === "http:" && isLoopback(url)));
  } catch {
    return false;
  }
}

/** 聞いていない項目は捨て、形が合わなければ例外にする。例外の文に値は入れない */
export function checkValues(fields: QuestionField[], raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = Object.hasOwn(raw, f.name) ? raw[f.name] : undefined;
    const bad = (why: string) => invalid(`「${f.label}」${why}`);
    if (v === undefined || v === null || (v === "" && !(f.type === "text" && f.required && f.minLength === 0)) || (Array.isArray(v) && !v.length && !f.required)) {
      if (f.required) throw bad("を入力してください");
      continue;
    }
    switch (f.type) {
      case "text":
        if (typeof v !== "string" || v.length > MAX_VALUE_CHARS) throw bad("の値が正しくありません");
        if (f.minLength !== undefined && v.length < f.minLength) throw bad(`は ${f.minLength} 文字以上で入力してください`);
        if (f.maxLength !== undefined && v.length > f.maxLength) throw bad(`は ${f.maxLength} 文字以内で入力してください`);
        if (f.format === "email" && !/^[^\s@]+@[^\s@]+$/.test(v)) throw bad("はメールアドレスの形で入力してください");
        if (f.format === "uri" && !URL.canParse(v)) throw bad("は URL の形で入力してください");
        if ((f.format === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) || (f.format?.startsWith("date") && Number.isNaN(Date.parse(v)))) throw bad("の日付が正しくありません");
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v) || (f.integer && !Number.isInteger(v))) throw bad(f.integer ? "は整数で入力してください" : "は数で入力してください");
        if (f.min !== undefined && v < f.min) throw bad(`は ${f.min} 以上で入力してください`);
        if (f.max !== undefined && v > f.max) throw bad(`は ${f.max} 以下で入力してください`);
        break;
      case "boolean":
        if (typeof v !== "boolean") throw bad("の値が正しくありません");
        break;
      case "select":
        if (!f.options.some((o) => o.value === v)) throw bad("は候補から選んでください");
        break;
      case "multi":
        if (!Array.isArray(v) || new Set(v).size !== v.length || !v.every((x) => f.options.some((o) => o.value === x))) throw bad("は候補から選んでください");
        if (f.minItems !== undefined && v.length < f.minItems) throw bad(`は ${f.minItems} 個以上選んでください`);
        if (f.maxItems !== undefined && v.length > f.maxItems) throw bad(`は ${f.maxItems} 個まで選べます`);
    }
    out[f.name] = v;
  }
  return out;
}
