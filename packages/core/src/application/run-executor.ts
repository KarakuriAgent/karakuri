import { addUsage, emptyUsage, type AgentProfile, type ChatMessage, type MessageAuthor, type RunEvent, type Session, type UserInput } from "../domain/types.js";
import type { AgentEngine, Clock, IdGenerator, Logger, RunHandle, Stores } from "../ports/index.js";
import type { RunChannel, RunRegistry } from "./run-registry.js";
import type { AgentSpecBuilder, SpecExtras } from "./spec-builder.js";

export interface RunExecutorDeps {
  stores: Stores;
  engine: AgentEngine;
  specBuilder: AgentSpecBuilder;
  runs: RunRegistry;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

export interface StartedRun {
  runId: string;
  sessionId: string;
  channel: RunChannel;
  /** 実行が終わるまで待つ */
  done: Promise<{ messages: ChatMessage[]; events: RunEvent[] }>;
}

export interface RunStartRequest {
  session: Session;
  agent: AgentProfile;
  input: UserInput;
  author?: MessageAuthor;
  extras?: SpecExtras;
  /** steer した入力が会話に入ったとき。戻り値を履歴に保存する */
  onInputConsumed?(inputId: string): Promise<UserInput | undefined>;
}

/** ほかの Bot からのメッセージは、誰からのものかをモデルに伝える */
export function textForModel(text: string, author?: MessageAuthor): string {
  if (author?.type !== "agent") return text;
  return `[Bot「${author.name}」(id: ${author.agentId}) からの${author.reply ? "返信" : "メッセージ"}]\n${text}`;
}

const forModel = (m: ChatMessage): ChatMessage =>
  m.role === "user" && m.author?.type === "agent"
    ? { ...m, parts: m.parts.map((p) => (p.type === "text" ? { ...p, text: textForModel(p.text, m.author) } : p)) }
    : m;

/**
 * 1 回の実行を開始し、結果を保存する。チャットと Bot Chat の共通部分。
 * 実行は呼び出し元（HTTP 接続）から独立して最後まで走る。
 */
export class RunExecutor {
  constructor(private readonly d: RunExecutorDeps) {}

  async start(req: RunStartRequest): Promise<StartedRun> {
    const { stores, engine, specBuilder, runs, ids, logger } = this.d;
    const { session, agent, input } = req;
    const sessionId = session.id;
    const runId = ids.next("run");
    const channel = runs.acquire(sessionId, agent.id, runId); // 実行中なら busy を投げる

    try {
      const spec = await specBuilder.resolve(agent, sessionId, req.extras);
      const history = (await stores.messages.listBySession(sessionId)).map(forModel);

      const userMessage = this.userMessage(sessionId, runId, input, req.author);
      await stores.messages.append([userMessage]);
      await stores.sessions.upsert({
        ...session,
        title: session.title ?? (session.kind === "chat" ? input.text.slice(0, 40) : undefined),
        updatedAt: userMessage.createdAt,
      });

      const handle = engine.start({ runId, sessionId, spec, history, input: { ...input, text: textForModel(input.text, req.author) } });
      runs.attach(runId, handle);
      channel.publish({ type: "run.started", runId, sessionId, userMessage });

      const done = this.pump(channel, handle, req).finally(() => runs.release(sessionId, runId));
      done.catch((e) => logger.error("run pump failed", { runId, error: String(e) }));
      return { runId, sessionId, channel, done };
    } catch (e) {
      // 開始前に失敗したら排他を解除
      channel.publish({ type: "run.failed", runId, error: (e as Error).message });
      runs.release(sessionId, runId);
      throw e;
    }
  }

  private userMessage(sessionId: string, runId: string, input: UserInput, author?: MessageAuthor): ChatMessage {
    return {
      id: this.d.ids.next("msg"),
      sessionId,
      role: "user",
      ...(author ? { author } : {}),
      parts: [{ type: "text", text: input.text }, ...(input.images ?? []).map((i) => ({ type: "image" as const, ...i }))],
      meta: { runId },
      createdAt: this.d.clock.now().toISOString(),
    };
  }

  private async pump(channel: RunChannel, handle: RunHandle, req: RunStartRequest) {
    const { stores, clock, logger } = this.d;
    const runId = channel.runId;
    const sessionId = channel.sessionId;
    const saved: ChatMessage[] = [];
    const events: RunEvent[] = [];
    let usage = emptyUsage();
    const emit = (e: RunEvent) => {
      events.push(e);
      channel.publish(e);
    };
    try {
      for await (const e of handle.events) {
        if (e.type === "input.consumed") {
          const input = await req.onInputConsumed?.(e.inputId);
          if (!input) continue;
          const message = this.userMessage(sessionId, runId, input, { type: "user" });
          await stores.messages.append([message]);
          emit({ type: "message.injected", runId, inboxId: e.inputId, message });
          continue;
        }
        if (e.type === "message.completed") {
          await stores.messages.append([e.message]);
          saved.push(e.message);
          if (e.message.meta.usage) usage = addUsage(usage, e.message.meta.usage);
        }
        emit(e);
      }
      const result = await handle.done;
      // イベントで届かなかったメッセージがあれば保存（エンジン実装の保険）
      const missing = result.messages.filter((m) => !saved.some((s) => s.id === m.id));
      if (missing.length) {
        await stores.messages.append(missing);
        saved.push(...missing);
      }
      emit(
        result.error || result.aborted
          ? { type: "run.failed", runId, error: result.error ?? "aborted", aborted: result.aborted }
          : { type: "run.completed", runId, usage: result.usage ?? usage },
      );
    } catch (e) {
      logger.error("run failed", { runId, error: String(e) });
      emit({ type: "run.failed", runId, error: (e as Error).message });
    }
    const s = await stores.sessions.get(sessionId);
    if (s) await stores.sessions.upsert({ ...s, updatedAt: clock.now().toISOString() });
    return { messages: saved, events };
  }
}
