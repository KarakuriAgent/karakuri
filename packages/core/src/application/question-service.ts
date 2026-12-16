import { conflict, invalid, notFound } from "../domain/errors.js";
import type { QuestionAnswer, RunEvent, QuestionField, QuestionRequest, ToolQuestion } from "../domain/types.js";
import type { Clock, IdGenerator, Stores } from "../ports/index.js";
import { isLoopback } from "../util/loopback.js";
import { APPROVAL_TTL_MS } from "./approval-service.js";
import type { EventHub } from "./event-hub.js";
import type { RunRegistry } from "./run-registry.js";

const MAX_VALUE_CHARS = 20_000;

export interface QuestionServiceDeps {
  runs: RunRegistry;
  stores: Pick<Stores, "sessions">;
  hub: EventHub;
  ids: IdGenerator;
  clock: Clock;
}

type From = Pick<ToolQuestion, "agentId" | "sessionId" | "runId" | "callId" | "providerId" | "from" | "background">;

/**
 * 道具の途中で、ユーザーに質問して答えを待つ。
 * 答えには個人の情報が入るので、質問も答えもメモリにだけ置き、イベントにもログにも答えを載せない。
 */
export class QuestionService {
  private readonly waiting = new Map<string, { q: ToolQuestion; resolve(a: QuestionAnswer): void }>();

  constructor(private readonly d: QuestionServiceDeps) {}

  /** 待っているもの（古い順） */
  list(): ToolQuestion[] {
    return [...this.waiting.values()].map((w) => w.q);
  }

  /** 答えか、中断・期限切れ（cancel）まで待つ */
  async ask(from: From, request: QuestionRequest, signal?: AbortSignal): Promise<QuestionAnswer> {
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
    let cancel = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!from.background) runs.hold(runId);
    try {
      return await new Promise<QuestionAnswer>((resolve) => {
        cancel = () => resolve({ action: "cancel" });
        this.waiting.set(q.id, { q, resolve });
        timer = setTimeout(cancel, APPROVAL_TTL_MS);
        signal?.addEventListener("abort", cancel, { once: true });
        publish({ type: "question.asked", runId, question: q });
      });
    } finally {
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
