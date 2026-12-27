// 外のサーバーで長く続く処理：番号を覚えて裏で待ち、終わったら Bot の受信箱に入れる
import { invalid, notFound } from "../domain/errors.js";
import type { RemoteTask, ToolJob } from "../domain/types.js";
import type { Clock, IdGenerator, Logger, Stores, ToolContext, ToolResult } from "../ports/index.js";
import { questionNote } from "../util/question-record.js";
import { KeyedLock } from "../util/keyed-lock.js";
import { sleep } from "../util/sleep.js";
import type { Interactions } from "./interactions.js";
import type { EventAuthor } from "./subscription-service.js";
import { truncateText } from "./tool-runner.js";
import { isExposed, type ToolService } from "./tool-service.js";

const DAY_MS = 24 * 3600_000;
/** 待つのも、終わったものを残しておくのも、ここまで */
const KEEP_MS = 7 * DAY_MS;
const MIN_RETRY_MS = 2_000;
const MAX_RETRY_MS = 5 * 60_000;
const MAX_OPEN = 10;
/** 終わった知らせで Bot が動き、また裏に回す、の繰り返しを止める */
const MAX_PER_HOUR = 20;
const MAX_RESULT_CHARS = 200_000;
/** 受信箱に入れる分。全文は、確かめる道具と画面で見る */
const MAX_EVENT_TOKENS = 4_000;

const STATE: Record<RemoteTask["status"], string> = { running: "続いています", done: "終わりました", failed: "失敗しました", stopped: "止めました", expired: "期限までに終わりませんでした" };
const JOB: Record<RemoteTask["status"], ToolJob["status"]> = { running: "running", done: "exited", failed: "failed", stopped: "stopped", expired: "timeout" };

export interface RemoteTaskServiceDeps {
  stores: Stores;
  tools: ToolService;
  interactions: Interactions;
  /** Bot の受信箱に入れる */
  deliver(agentId: string, author: EventAuthor, text: string): Promise<void>;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

interface Waiting {
  ac: AbortController;
  /** サーバーが伝えてきた今の様子か、つながらない理由 */
  note?: string;
}

export class RemoteTaskService {
  private readonly waiting = new Map<string, Waiting>();
  private readonly lock = new KeyedLock();
  private stopped = true;

  constructor(private readonly d: RemoteTaskServiceDeps) {}

  /** 起動時に、受信箱の再開の後で呼ぶ */
  async start(): Promise<void> {
    this.stopped = false;
    await this.purge();
    for (const t of await this.d.stores.remoteTasks.list()) {
      if (t.status === "running") this.wait(t);
      else if (!t.delivered) await this.hand(t);
    }
  }

  /** 道具を閉じる前に呼ぶ。相手の処理は止めない */
  stop(): void {
    this.stopped = true;
    for (const id of [...this.waiting.keys()]) this.unwait(id);
  }

  /** 道具の途中で、続きを裏に回す。戻り値は道具の結果になる */
  async add(from: { agentId: string; providerId: string; tool: string; label: string }, ctx: ToolContext, task: { ref: string; expiresAt?: string }): Promise<ToolResult> {
    return this.lock.run(`add:${from.agentId}`, async () => {
      await this.purge();
      const now = this.d.clock.now().getTime();
      const own = await this.listOf(from.agentId);
      if (own.filter((t) => t.status === "running").length >= MAX_OPEN) throw invalid(`裏で待てるのは ${MAX_OPEN} 件までです。この処理の結果は受け取れません`);
      if (own.filter((t) => now - Date.parse(t.createdAt) < 3600_000).length >= MAX_PER_HOUR) throw invalid(`裏で待てるのは、1 時間に ${MAX_PER_HOUR} 件までです。この処理の結果は受け取れません`);
      const limit = new Date(now + KEEP_MS).toISOString();
      const t: RemoteTask = {
        id: this.d.ids.next("task"),
        ...from,
        sessionId: ctx.sessionId,
        callId: ctx.callId,
        ref: task.ref,
        status: "running",
        createdAt: new Date(now).toISOString(),
        expiresAt: task.expiresAt && task.expiresAt < limit ? task.expiresAt : limit,
      };
      await this.d.stores.remoteTasks.upsert(t);
      this.wait(t);
      const bot = (await this.d.stores.agents.get(t.agentId))?.kind === "bot";
      const next = bot ? "終わったら、結果が自動で届きます。待つために呼び直さないでください" : "この会話には自動では届きません。後で、続いている処理を確認する道具に、この ID を渡して確かめてください";
      return { content: [{ type: "text", text: `処理はまだ続いています（ID: ${t.id}）。${next}` }] };
    });
  }

  /** 確かめる道具の中身 */
  async check(agentId: string, providerId: string, id?: string): Promise<ToolResult> {
    const own = (await this.listOf(agentId)).filter((t) => t.providerId === providerId);
    const line = (t: RemoteTask) => `${t.id}：${t.label}（${t.createdAt}）${STATE[t.status]}`;
    if (!id) return { content: [{ type: "text", text: own.slice(0, 20).map(line).join("\n") || "頼んで続いている処理はありません" }] };
    const t = own.find((x) => x.id === id);
    if (!t) throw invalid(`ID が '${id}' の処理はありません`);
    const note = t.status === "running" ? this.waiting.get(id)?.note : undefined;
    return { content: [{ type: "text", text: [line(t), note, t.result].filter(Boolean).join("\n\n") }], ...(t.status === "failed" ? { isError: true } : {}) };
  }

  // ── 画面 ───────────────────────────────────────────────

  async jobs(agentId: string): Promise<ToolJob[]> {
    return Promise.all((await this.listOf(agentId)).map(async (t) => this.job(t, false)));
  }

  async get(agentId: string, id: string): Promise<ToolJob | undefined> {
    const t = await this.d.stores.remoteTasks.get(id);
    return t?.agentId === agentId ? this.job(t, true) : undefined;
  }

  private async job(t: RemoteTask, output: boolean): Promise<ToolJob> {
    const p = await this.d.stores.toolProviders.get(t.providerId);
    return {
      id: t.id,
      remote: true,
      command: `${p?.name ?? t.providerId}：${t.label}`,
      status: JOB[t.status],
      startedAt: t.createdAt,
      ...(t.endedAt ? { endedAt: t.endedAt } : {}),
      ...(output ? { output: t.result ?? this.waiting.get(t.id)?.note ?? "" } : {}),
    };
  }

  /** 相手に止めるよう頼み、待つのもやめる。相手が従うとは限らない */
  async cancel(agentId: string, id: string): Promise<ToolJob> {
    const t = await this.d.stores.remoteTasks.get(id);
    if (t?.agentId !== agentId) throw notFound("job", id);
    if (t.status === "running") {
      this.unwait(id);
      const problem = await this.d.tools.cancelTask(t.providerId, t.ref).then(() => undefined, (e) => (e as Error).message);
      await this.end(id, "stopped", problem ? `止める頼みが届きませんでした。処理は続いているかもしれません（${problem}）` : "止めるよう頼みました", false);
    }
    return this.job((await this.d.stores.remoteTasks.get(id))!, true);
  }

  // ── 設定の変更 ─────────────────────────────────────────

  /** 提供元の設定を変えた・ログインした・消した後に呼ぶ。待たずにつなぎ直す */
  async providerChanged(id: string): Promise<void> {
    const p = await this.d.stores.toolProviders.get(id);
    for (const t of (await this.d.stores.remoteTasks.list()).filter((x) => x.providerId === id)) {
      this.unwait(t.id);
      if (!p) await this.d.stores.remoteTasks.delete(t.id);
      else if (t.status === "running") this.wait(t);
    }
  }

  /** Bot を保存した・消した後に呼ぶ。外した道具の処理は止める */
  async agentChanged(agentId: string): Promise<void> {
    const agent = await this.d.stores.agents.get(agentId);
    for (const t of await this.listOf(agentId)) {
      if (agent?.tools.some((b) => b.providerId === t.providerId && b.include.length)) continue;
      // つながらない相手を待って、保存や削除を止めない
      if (t.status === "running") {
        this.unwait(t.id);
        void this.d.tools.cancelTask(t.providerId, t.ref).catch(() => {});
        await this.end(t.id, "stopped", "道具を外したので、待つのをやめました", false);
      }
      if (!agent) await this.d.stores.remoteTasks.delete(t.id);
    }
  }

  // ── 待つ ───────────────────────────────────────────────

  private wait(t: RemoteTask): void {
    if (this.stopped) return;
    const w: Waiting = { ac: new AbortController() };
    this.waiting.set(t.id, w);
    void this.run(t, w)
      .catch((e) => this.d.logger.error("remote task failed", { id: t.id, error: String(e) }))
      .finally(() => {
        if (this.waiting.get(t.id) === w) this.waiting.delete(t.id);
      });
  }

  private unwait(id: string): void {
    this.waiting.get(id)?.ac.abort();
    this.waiting.delete(id);
  }

  private async run(t: RemoteTask, w: Waiting): Promise<void> {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), Math.max(0, Date.parse(t.expiresAt) - this.d.clock.now().getTime()));
    timer.unref();
    const signal = AbortSignal.any([w.ac.signal, late.signal]);
    const talk = this.d.interactions.open(t.agentId, true)({ origin: { providerId: t.providerId, tool: t.tool } }, { runId: t.id, sessionId: t.sessionId, callId: t.callId });
    let wait = MIN_RETRY_MS;
    try {
      while (!signal.aborted) {
        const p = await this.d.stores.toolProviders.get(t.providerId);
        if (!p?.enabled || !isExposed(p, t.tool)) {
          // 設定が変わったら、また呼ばれる
          w.note = "この道具は、今は使えません";
          await sleep(MAX_RETRY_MS, signal);
          continue;
        }
        try {
          const r = await this.d.tools.waitTask(t.providerId, t.ref, {
            signal,
            ask: async (q, s) => (talk ? talk.ask(q, s ? AbortSignal.any([s, signal]) : signal) : { action: "cancel" }),
            generate: async (r, s) => talk?.generate(r, s ? AbortSignal.any([s, signal]) : signal),
            onStatus: (text) => {
              w.note = text;
              wait = MIN_RETRY_MS;
            },
          });
          if (!signal.aborted) return await this.end(t.id, r.isError ? "failed" : "done", [textOf(r), ...(talk?.asked.length ? [questionNote(talk.asked)] : [])].join("\n\n"), true);
        } catch (e) {
          if (signal.aborted) break;
          w.note = `確かめられませんでした。また試します（${(e as Error)?.message || String(e)}）`;
          await sleep(wait, signal);
          wait = Math.min(wait * 2, MAX_RETRY_MS);
        }
      }
      if (late.signal.aborted && !w.ac.signal.aborted) await this.end(t.id, "expired", "結果は受け取れませんでした。処理が続いているかは分かりません", true);
    } finally {
      clearTimeout(timer);
    }
  }

  private async end(id: string, status: RemoteTask["status"], result: string, tell: boolean): Promise<void> {
    await this.lock.run(id, async () => {
      const cur = await this.d.stores.remoteTasks.get(id);
      if (cur?.status !== "running") return;
      const next: RemoteTask = { ...cur, status, result: result.length > MAX_RESULT_CHARS ? `${result.slice(0, MAX_RESULT_CHARS)}\n[… ここから後ろは保存していません …]` : result, endedAt: this.now(), ...(tell ? {} : { delivered: true }) };
      await this.d.stores.remoteTasks.upsert(next);
      if (tell) await this.hand(next);
    });
  }

  /** 終わったことを、頼んだ Bot に届ける */
  private async hand(t: RemoteTask): Promise<void> {
    const [p, agent] = await Promise.all([this.d.stores.toolProviders.get(t.providerId), this.d.stores.agents.get(t.agentId)]);
    if (p && agent?.kind === "bot") {
      const body = truncateText(t.result ?? "", MAX_EVENT_TOKENS, "。全文は、続いている処理を確認する道具で見られます");
      await this.d.deliver(t.agentId, { type: "event", providerId: p.id, name: p.name, taskId: t.id }, `前に頼んだ処理「${t.label}」（ID: ${t.id}）は、${STATE[t.status]}。\n\n${body}`);
    }
    await this.d.stores.remoteTasks.upsert({ ...t, delivered: true });
  }

  private async listOf(agentId: string): Promise<RemoteTask[]> {
    return (await this.d.stores.remoteTasks.list()).filter((t) => t.agentId === agentId).sort((a, b) => `${b.createdAt}${b.id}`.localeCompare(`${a.createdAt}${a.id}`));
  }

  private async purge(): Promise<void> {
    const before = new Date(this.d.clock.now().getTime() - KEEP_MS).toISOString();
    for (const t of await this.d.stores.remoteTasks.list()) if (t.endedAt && t.endedAt < before) await this.d.stores.remoteTasks.delete(t.id);
  }

  private now(): string {
    return this.d.clock.now().toISOString();
  }
}

/** 受信箱も画面も、文字だけを扱う */
function textOf(r: ToolResult): string {
  const images = r.content.filter((c) => c.type === "image").length;
  return [...r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])), ...(images ? [`[画像 ${images} 枚は、裏で受け取ったため省略しました]`] : [])].join("\n");
}
