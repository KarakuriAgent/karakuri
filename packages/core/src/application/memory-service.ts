import { invalid, notFound } from "../domain/errors.js";
import type { MemoryItem, MemoryRevision } from "../domain/types.js";
import type { AgentEngine, Clock, IdGenerator, Logger, Stores } from "../ports/index.js";
import { KeyedLock } from "../util/keyed-lock.js";
import { planContext } from "./context-window.js";
import type { EventHub } from "./event-hub.js";
import { applyOps, enforceLimits, memoryInstruction, parseOps, renderMemory } from "./memory-rules.js";
import { normalizeDue } from "./memory-dates.js";
import { defaultTimezone, forModel, formatTimestamp } from "./message-format.js";
import type { PreparedRun } from "./run-executor.js";

const MAX_BLOCKED_CALLS = 3;
const MAX_OUTPUT_TOKENS = 4096;

export interface MemoryServiceDeps {
  stores: Stores;
  engine: AgentEngine;
  hub: EventHub;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

export type MemoryUpdateResult = "applied" | "failed" | "discarded";

/** Bot の中期記憶（今やっていること）。会話の切り詰めと同時に更新する */
export class MemoryService {
  private readonly lock = new KeyedLock();
  /** 編集のたびに増やす。更新の途中で変わっていたら、その更新は捨てる */
  private readonly epochs = new Map<string, number>();

  constructor(private readonly d: MemoryServiceDeps) {}

  /** システムプロンプトに入れる部分 */
  async prompt(agentId: string): Promise<string | undefined> {
    return renderMemory(await this.active(agentId), await this.timezone());
  }

  list(agentId: string, status?: MemoryItem["status"]): Promise<MemoryItem[]> {
    return this.d.stores.memory.listItems(agentId, status);
  }

  listRevisions(agentId: string): Promise<MemoryRevision[]> {
    return this.d.stores.memory.listRevisions(agentId);
  }

  // ── ユーザーによる管理 ─────────────────────────────────

  add(agentId: string, input: { text: string; due?: string }): Promise<MemoryItem> {
    return this.edit(agentId, async () => {
      const now = this.now();
      const timezone = await this.timezone();
      const item: MemoryItem = {
        id: this.d.ids.next("mem"),
        agentId,
        text: input.text,
        ...(input.due ? { due: checkDue(input.due, timezone) } : {}),
        quote: "",
        status: "active",
        editedAt: now,
        confirmedAt: now,
        missedUpdates: 0,
        createdAt: now,
      };
      const items = enforceLimits([...(await this.active(agentId)), item], timezone);
      await this.d.stores.memory.apply({ agentId, items });
      return items.find((i) => i.id === item.id)!;
    });
  }

  update(agentId: string, id: string, patch: { text?: string; due?: string | null }): Promise<MemoryItem> {
    return this.edit(agentId, async () => {
      const cur = await this.mustGetActive(agentId, id);
      const now = this.now();
      const timezone = await this.timezone();
      const next: MemoryItem = { ...cur, text: patch.text ?? cur.text, editedAt: now, confirmedAt: now, missedUpdates: 0 };
      if (patch.due === null) delete next.due;
      else if (patch.due) next.due = checkDue(patch.due, timezone);
      const items = enforceLimits((await this.active(agentId)).map((i) => (i.id === id ? next : i)), timezone);
      await this.d.stores.memory.apply({ agentId, items });
      return items.find((i) => i.id === id)!;
    });
  }

  remove(agentId: string, id: string): Promise<void> {
    return this.edit(agentId, async () => {
      const cur = await this.mustGetActive(agentId, id);
      await this.d.stores.memory.apply({ agentId, items: [{ ...cur, status: "archived", archivedReason: "user" }] });
    });
  }

  /** その更新の前の状態に戻す。戻す操作も履歴に残るので、やり直せる */
  restore(agentId: string, revisionId: string): Promise<MemoryItem[]> {
    return this.edit(agentId, async () => {
      const rev = (await this.d.stores.memory.listRevisions(agentId)).find((r) => r.id === revisionId);
      if (!rev) throw notFound("revision", revisionId);
      const before = await this.active(agentId);
      const kept = new Set(rev.before.map((i) => i.id));
      await this.d.stores.memory.apply({
        agentId,
        items: [...before.filter((i) => !kept.has(i.id)).map((i): MemoryItem => ({ ...i, status: "archived", archivedReason: "restored" })), ...rev.before],
        revision: { id: this.d.ids.next("rev"), agentId, trigger: "restore", status: "applied", accepted: [], rejected: [], before, durationMs: 0, createdAt: this.now() },
      });
      return this.active(agentId);
    });
  }

  /** 会話のリセット。すべて外す */
  clear(agentId: string): Promise<void> {
    return this.edit(agentId, async () => {
      const items = (await this.active(agentId)).map((i): MemoryItem => ({ ...i, status: "archived", archivedReason: "reset" }));
      await this.d.stores.memory.apply({ agentId, items });
    });
  }

  deleteAll(agentId: string): Promise<void> {
    return this.lock.run(agentId, async () => {
      this.bump(agentId);
      await this.d.stores.memory.deleteByAgent(agentId);
    });
  }

  private async timezone(): Promise<string> {
    return (await this.d.stores.settings.get()).timezone ?? defaultTimezone();
  }

  private edit<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    return this.lock.run(agentId, async () => {
      const r = await fn();
      this.bump(agentId);
      this.d.hub.publish({ agentId, event: { type: "memory.updated" } });
      return r;
    });
  }

  // ── 会話からの更新 ─────────────────────────────────────

  /**
   * 会話から記憶を更新し、同じトランザクションで会話を切り詰める。
   * 中断・編集との競合では何も変えない。失敗したときは、forced なら切り詰めだけ行う。
   */
  async updateFromChat(req: {
    agentId: string;
    trigger: "auto" | "forced" | "manual";
    /** 記憶を読んだ後に会話が変わらないよう、ここで組み立てる */
    prepare: () => Promise<PreparedRun>;
    signal: AbortSignal;
    /** 反映してよいかを最後に確かめる場所。false を返したら捨てる */
    commit: (apply: () => Promise<boolean>) => Promise<boolean>;
  }): Promise<MemoryUpdateResult> {
    const { agentId, signal } = req;
    const epoch = this.epoch(agentId);
    const started = Date.now();
    const before = await this.active(agentId);
    const prepared = await req.prepare();
    if (signal.aborted) return "discarded";

    this.d.hub.publish({ agentId, event: { type: "memory.updating" } });
    const base = { id: this.d.ids.next("rev"), agentId, trigger: req.trigger, before, createdAt: this.now() };
    const { startMessageId } = planContext({ ...prepared, context: prepared.session.context });
    const context = startMessageId ? { sessionId: prepared.session.id, startMessageId, trimmedAt: this.now() } : undefined;

    let items: MemoryItem[] = [];
    let revision: MemoryRevision;
    try {
      const ops = parseOps(await this.ask(prepared, before.length === 0, signal));
      const r = applyOps({
        ops,
        active: before,
        deletedByUser: (await this.list(agentId, "archived")).filter((i) => i.archivedReason === "user"),
        history: prepared.history,
        agentId,
        now: this.now(),
        timezone: prepared.timezone,
        nextId: () => this.d.ids.next("mem"),
      });
      items = r.changed;
      revision = { ...base, status: "applied", accepted: r.accepted, rejected: r.rejected, durationMs: Date.now() - started };
    } catch (e) {
      const error = (e as Error).message;
      if (!signal.aborted) this.d.logger.warn("memory update failed", { agentId, error });
      revision = { ...base, status: "failed", error, accepted: [], rejected: [], durationMs: Date.now() - started };
    }

    const failed = revision.status === "failed";
    const trim = !failed || req.trigger === "forced" ? context : undefined;
    const done = await req.commit(() =>
      this.lock.run(agentId, async () => {
        if (signal.aborted || this.epoch(agentId) !== epoch) return false;
        await this.d.stores.memory.apply({ agentId, items, revision, context: trim });
        return true;
      }),
    );
    const result: MemoryUpdateResult = !done ? "discarded" : failed ? "failed" : "applied";
    if (result === "applied") this.d.hub.publish({ agentId, event: { type: "memory.updated", revisionId: revision.id } });
    else this.d.hub.publish({ agentId, event: { type: "memory.failed", error: done ? (revision.error ?? "") : "中断しました" } });
    return result;
  }

  /** 今の会話の末尾に指示を足して送る。先頭側を変えないので、読み込み済みのキャッシュが効く */
  private async ask(p: PreparedRun, empty: boolean, signal: AbortSignal): Promise<string> {
    const { model } = p.spec;
    let blocked = 0;
    const handle = this.d.engine.start({
      runId: this.d.ids.next("mru"),
      sessionId: p.session.id,
      spec: {
        // ツール定義も思考の設定も、普段の返信と同じにする（どちらも変えるとキャッシュがすべて無効になる）
        ...p.spec,
        params: { ...p.spec.params, maxTokens: Math.min(model.maxTokens, MAX_OUTPUT_TOKENS) },
        hooks: {
          beforeToolCall: async () => {
            if (++blocked >= MAX_BLOCKED_CALLS) handle.abort(); // 断っても呼び続けるモデルがある
            return { block: true, reason: "記憶の整理中はツールを使えません。確認と変更案だけを出力してください" };
          },
        },
      },
      history: p.history.map((m) => forModel(m, p.timezone)),
      input: { text: memoryInstruction(formatTimestamp(this.now(), p.timezone), empty) },
    });
    const onAbort = () => handle.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      signal.throwIfAborted();
      const r = await handle.done;
      signal.throwIfAborted();
      if (r.error || r.aborted) throw new Error(r.error ?? "aborted");
      const last = r.messages.filter((m) => m.role === "assistant").at(-1);
      return last?.parts.flatMap((x) => (x.type === "text" ? [x.text] : [])).join("") ?? "";
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private active(agentId: string): Promise<MemoryItem[]> {
    return this.d.stores.memory.listItems(agentId, "active");
  }

  private async mustGetActive(agentId: string, id: string): Promise<MemoryItem> {
    const i = (await this.active(agentId)).find((x) => x.id === id);
    if (!i) throw notFound("memory", id);
    return i;
  }

  private epoch(agentId: string): number {
    return this.epochs.get(agentId) ?? 0;
  }
  private bump(agentId: string): void {
    this.epochs.set(agentId, this.epoch(agentId) + 1);
  }
  private now(): string {
    return this.d.clock.now().toISOString();
  }
}

function checkDue(s: string, timezone: string): string {
  const due = normalizeDue(s, timezone);
  if (!due) throw invalid("due は YYYY-MM-DD か YYYY-MM-DDTHH:mm で指定してください");
  return due;
}
