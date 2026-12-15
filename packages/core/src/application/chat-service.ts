import { invalid, notFound } from "../domain/errors.js";
import { addUsage, emptyUsage, type ChatMessage, type RunEvent, type Session, type UserInput } from "../domain/types.js";
import type { AgentEngine, Clock, IdGenerator, Logger, Stores } from "../ports/index.js";
import type { RunChannel, RunRegistry } from "./run-registry.js";
import type { AgentSpecBuilder } from "./spec-builder.js";

export interface ChatServiceDeps {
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

/** セッション管理とチャット実行 */
export class ChatService {
  constructor(private readonly d: ChatServiceDeps) {}

  // ── sessions ───────────────────────────────────────────

  listSessions(): Promise<Session[]> {
    return this.d.stores.sessions.list();
  }

  async getSession(id: string): Promise<Session> {
    const s = await this.d.stores.sessions.get(id);
    if (!s) throw notFound("session", id);
    return s;
  }

  async createSession(input: { agentId?: string; title?: string }): Promise<Session> {
    const agentId = input.agentId ?? (await this.d.stores.settings.get()).defaultAgentId;
    if (!agentId) throw invalid("agentId が指定されておらず、defaultAgentId も未設定です");
    if (!(await this.d.stores.agents.get(agentId))) throw notFound("agent", agentId);
    const now = this.d.clock.now().toISOString();
    return this.d.stores.sessions.upsert({ id: this.d.ids.next("ses"), agentId, title: input.title, createdAt: now, updatedAt: now });
  }

  async updateSession(id: string, patch: { agentId?: string; title?: string }): Promise<Session> {
    const s = await this.getSession(id);
    if (patch.agentId && !(await this.d.stores.agents.get(patch.agentId))) throw notFound("agent", patch.agentId);
    return this.d.stores.sessions.upsert({ ...s, ...patch, updatedAt: this.d.clock.now().toISOString() });
  }

  async deleteSession(id: string): Promise<void> {
    await this.getSession(id);
    this.d.runs.abort(id);
    await this.d.stores.messages.deleteBySession(id);
    await this.d.stores.sessions.delete(id);
  }

  async listMessages(sessionId: string): Promise<ChatMessage[]> {
    await this.getSession(sessionId);
    return this.d.stores.messages.listBySession(sessionId);
  }

  // ── chat ───────────────────────────────────────────────

  /**
   * メッセージを送って実行を開始する。
   * 実行は呼び出し元（HTTP 接続）から独立して最後まで走り、結果は保存される。
   */
  async send(sessionId: string, input: UserInput): Promise<StartedRun> {
    const { stores, engine, specBuilder, runs, ids, clock, logger } = this.d;
    const session = await this.getSession(sessionId);
    const agent = await stores.agents.get(session.agentId);
    if (!agent) throw notFound("agent", session.agentId);

    const runId = ids.next("run");
    const channel = runs.acquire(sessionId, runId); // 実行中なら busy を投げる

    try {
      const spec = await specBuilder.resolve(agent, sessionId);
      const history = await stores.messages.listBySession(sessionId);

      const userMessage: ChatMessage = {
        id: ids.next("msg"),
        sessionId,
        role: "user",
        parts: [{ type: "text", text: input.text }, ...(input.images ?? []).map((i) => ({ type: "image" as const, ...i }))],
        meta: { runId },
        createdAt: clock.now().toISOString(),
      };
      await stores.messages.append([userMessage]);
      await stores.sessions.upsert({
        ...session,
        title: session.title ?? input.text.slice(0, 40),
        updatedAt: userMessage.createdAt,
      });

      const handle = engine.start({ runId, sessionId, spec, history, input });
      runs.attach(runId, handle);
      channel.publish({ type: "run.started", runId, sessionId, userMessage });

      const done = this.pump(channel, handle, sessionId).finally(() => runs.release(sessionId, runId));
      done.catch((e) => logger.error("run pump failed", { runId, error: String(e) }));
      return { runId, sessionId, channel, done };
    } catch (e) {
      // 開始前に失敗したら排他を解除
      channel.publish({ type: "run.failed", runId, error: (e as Error).message });
      runs.release(sessionId, runId);
      throw e;
    }
  }

  async abort(sessionId: string): Promise<{ aborted: boolean; runId?: string }> {
    await this.getSession(sessionId);
    const active = this.d.runs.activeRunOf(sessionId);
    return { aborted: this.d.runs.abort(sessionId), runId: active?.runId };
  }

  getRun(runId: string): RunChannel | undefined {
    return this.d.runs.getRun(runId);
  }

  activeRun(sessionId: string): RunChannel | undefined {
    return this.d.runs.activeRunOf(sessionId);
  }

  private async pump(channel: RunChannel, handle: import("../ports/index.js").RunHandle, sessionId: string) {
    const { stores, clock, logger } = this.d;
    const runId = channel.runId;
    const saved: ChatMessage[] = [];
    const events: RunEvent[] = [];
    let usage = emptyUsage();
    try {
      for await (const e of handle.events) {
        if (e.type === "message.completed") {
          await stores.messages.append([e.message]);
          saved.push(e.message);
          if (e.message.meta.usage) usage = addUsage(usage, e.message.meta.usage);
        }
        events.push(e);
        channel.publish(e);
      }
      const result = await handle.done;
      // イベントで届かなかったメッセージがあれば保存（エンジン実装の保険）
      const missing = result.messages.filter((m) => !saved.some((s) => s.id === m.id));
      if (missing.length) {
        await stores.messages.append(missing);
        saved.push(...missing);
      }
      const terminal: RunEvent =
        result.error || result.aborted
          ? { type: "run.failed", runId, error: result.error ?? "aborted", aborted: result.aborted }
          : { type: "run.completed", runId, usage: result.usage ?? usage };
      events.push(terminal);
      channel.publish(terminal);
    } catch (e) {
      logger.error("run failed", { runId, error: String(e) });
      const terminal: RunEvent = { type: "run.failed", runId, error: (e as Error).message };
      events.push(terminal);
      channel.publish(terminal);
    }
    const s = await stores.sessions.get(sessionId);
    if (s) await stores.sessions.upsert({ ...s, updatedAt: clock.now().toISOString() });
    return { messages: saved, events };
  }
}
