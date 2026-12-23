import { busy } from "../domain/errors.js";
import { isTerminalEvent, type RunEvent, type UserInput } from "../domain/types.js";
import type { EventHub } from "./event-hub.js";
import type { RunHandle } from "../ports/index.js";

/**
 * 1 回の実行のイベントを保持して配信する。
 * 購読者は途中から接続しても最初からリプレイされる（SSE の再接続に使う）。
 * HTTP 接続と実行の寿命を切り離すための仕組み。
 */
export class RunChannel {
  private readonly events: RunEvent[] = [];
  private readonly listeners = new Set<(e: RunEvent) => void>();
  private finished = false;
  finishedAt?: number;

  constructor(
    readonly runId: string,
    readonly sessionId: string,
    private readonly onPublish?: (e: RunEvent) => void,
  ) {}

  get isFinished() {
    return this.finished;
  }

  publish(e: RunEvent): void {
    if (this.finished) return;
    this.events.push(e);
    for (const l of this.listeners) l(e);
    if (isTerminalEvent(e)) {
      this.finished = true;
      this.finishedAt = Date.now();
      this.listeners.clear();
    }
    this.onPublish?.(e);
  }

  /** 過去分をリプレイしてから、終端イベントまでライブで流す */
  async *subscribe(signal?: AbortSignal): AsyncGenerator<RunEvent> {
    let cursor = 0;
    let wake: (() => void) | undefined;
    const onEvent = () => wake?.();
    this.listeners.add(onEvent);
    const onAbort = () => wake?.();
    signal?.addEventListener("abort", onAbort);
    try {
      while (true) {
        while (cursor < this.events.length) {
          const e = this.events[cursor++]!;
          yield e;
          if (isTerminalEvent(e)) return;
        }
        if (this.finished || signal?.aborted) return;
        await new Promise<void>((r) => (wake = r));
        wake = undefined;
      }
    } finally {
      this.listeners.delete(onEvent);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** 実行中の操作。準備中は中断だけできる */
export type RunControl = Pick<RunHandle, "abort" | "steer">;

interface ActiveRun {
  channel: RunChannel;
  handle?: RunControl;
  agentId: string;
  /** 使っているモデルのプロバイダー */
  providerId?: string;
  /** ユーザーの承認を待っている道具の数 */
  held: number;
  /** 承認のカードから届いた質問。会話に入るまでは、新しい承認を求めない */
  question?: string;
}

/** 実行中の run を管理する。セッションごとに同時実行は 1 本まで */
export class RunRegistry {
  private readonly bySession = new Map<string, ActiveRun>();
  private readonly byRun = new Map<string, ActiveRun>();
  private readonly idleWaiters = new Set<() => void>();

  constructor(
    private readonly hub?: EventHub,
    private readonly retainMs = 5 * 60_000,
  ) {}

  acquire(sessionId: string, agentId: string, runId: string): RunChannel {
    this.gc();
    const cur = this.bySession.get(sessionId);
    if (cur && !cur.channel.isFinished) throw busy(`セッション '${sessionId}' は実行中です（run ${cur.channel.runId}）`);
    const run: ActiveRun = {
      agentId,
      held: 0,
      channel: new RunChannel(runId, sessionId, (event) => {
        this.hub?.publish({ sessionId, agentId, event });
        if (isTerminalEvent(event)) this.notifyIdle();
      }),
    };
    this.bySession.set(sessionId, run);
    this.byRun.set(runId, run);
    return run.channel;
  }

  attach(runId: string, handle: RunControl, providerId?: string): void {
    const run = this.byRun.get(runId);
    if (!run) return;
    run.handle = handle;
    if (providerId) run.providerId = providerId;
  }

  /** モデルが動いている実行 */
  running(): { runId: string; sessionId: string; agentId: string; providerId: string }[] {
    return [...this.bySession.values()].flatMap(({ channel, agentId, providerId }) => (channel.isFinished || !providerId ? [] : [{ runId: channel.runId, sessionId: channel.sessionId, agentId, providerId }]));
  }

  release(sessionId: string, runId: string): void {
    const cur = this.bySession.get(sessionId);
    if (cur?.channel.runId === runId) this.bySession.delete(sessionId);
  }

  getRun(runId: string): RunChannel | undefined {
    return this.byRun.get(runId)?.channel;
  }

  activeRunOf(sessionId: string): RunChannel | undefined {
    const cur = this.bySession.get(sessionId);
    return cur && !cur.channel.isFinished ? cur.channel : undefined;
  }

  /** 実行中の会話に追加する。できなければ false */
  steer(sessionId: string, inputId: string, input: UserInput): boolean {
    const cur = this.bySession.get(sessionId);
    if (!cur || cur.channel.isFinished || !cur.handle?.steer) return false;
    cur.handle.steer(inputId, input);
    return true;
  }

  abort(sessionId: string): boolean {
    const cur = this.bySession.get(sessionId);
    if (!cur || cur.channel.isFinished || !cur.handle) return false;
    cur.handle.abort();
    return true;
  }

  /** 質問が会話に入るのを待つ。inputId は steer に渡したもの */
  setQuestion(runId: string, inputId: string): void {
    const run = this.byRun.get(runId);
    if (run) run.question = inputId;
  }

  hasQuestion(runId: string): boolean {
    return this.byRun.get(runId)?.question !== undefined;
  }

  inputConsumed(runId: string, inputId: string): void {
    const run = this.byRun.get(runId);
    if (run?.question === inputId) run.question = undefined;
  }

  /** 承認を待つ間は、モデルを使わないので実行中に数えない（何時間も、ほかの Bot の記憶の更新を止めないため） */
  hold(runId: string): void {
    const run = this.byRun.get(runId);
    if (!run) return;
    run.held++;
    this.notifyIdle();
  }

  resume(runId: string): void {
    const run = this.byRun.get(runId);
    if (run) run.held--;
  }

  /** どのチャットも実行中でなくなるまで待つ（signal で打ち切れる） */
  async whenIdle(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.isBusy()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          this.idleWaiters.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        this.idleWaiters.add(done);
        signal.addEventListener("abort", done);
      });
    }
  }

  private isBusy(): boolean {
    return [...this.bySession.values()].some((r) => !r.channel.isFinished && !r.held);
  }

  private notifyIdle(): void {
    if (!this.isBusy()) for (const w of [...this.idleWaiters]) w();
  }

  /** 終了済みチャネルを保持期間後に捨てる */
  private gc(): void {
    const now = Date.now();
    for (const [id, run] of this.byRun) {
      if (run.channel.finishedAt && now - run.channel.finishedAt > this.retainMs) this.byRun.delete(id);
    }
  }
}
