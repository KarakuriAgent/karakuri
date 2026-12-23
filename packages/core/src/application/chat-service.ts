import { conflict, invalid, notFound } from "../domain/errors.js";
import { normalizeModelOverride, type AgentProfile, type ChatMessage, type ModelOverride, type Session, type UserInput } from "../domain/types.js";
import type { Clock, IdGenerator, Stores } from "../ports/index.js";
import type { EventHub } from "./event-hub.js";
import type { RunExecutor, StartedRun } from "./run-executor.js";
import type { RunChannel, RunRegistry } from "./run-registry.js";

export interface ChatServiceDeps {
  stores: Stores;
  executor: RunExecutor;
  runs: RunRegistry;
  ids: IdGenerator;
  clock: Clock;
  /** 消したことを知らせる（長期記憶の索引から消すため） */
  hub?: EventHub;
}

/** 話題ごとに作るチャット。相手は常にチャット用エージェント（Bot Chat は BotService） */
export class ChatService {
  /** 実行中の会話に足した質問・音声言い足しのうち、まだ会話に入っていないもの */
  private readonly asked = new Map<string, { input: UserInput; receivedAt: string; voice?: boolean }>();

  constructor(private readonly d: ChatServiceDeps) {}

  // ── sessions ───────────────────────────────────────────

  async listSessions(): Promise<Session[]> {
    return (await this.d.stores.sessions.list()).filter((s) => s.kind === "chat");
  }

  async getSession(id: string): Promise<Session> {
    const s = await this.d.stores.sessions.get(id);
    if (!s || s.kind !== "chat") throw notFound("session", id);
    return s;
  }

  async createSession(input: { agentId?: string; title?: string; override?: ModelOverride }): Promise<Session> {
    const agent = await this.chatAgent(input.agentId);
    const override = normalizeModelOverride(input.override);
    if (override?.modelId && !(await this.d.stores.models.get(override.modelId))) throw notFound("model", override.modelId);
    const now = this.d.clock.now().toISOString();
    return this.d.stores.sessions.upsert({
      id: this.d.ids.next("ses"),
      kind: "chat",
      agentId: agent.id,
      title: input.title,
      ...(override ? { override } : {}),
      createdAt: now,
      updatedAt: now,
    });
  }

  async updateSession(id: string, patch: { agentId?: string; title?: string; override?: ModelOverride | null; nsfw?: boolean }): Promise<Session> {
    await this.getSession(id);
    if (patch.agentId) await this.chatAgent(patch.agentId);
    const nextPatch: Partial<Session> = {};
    if (patch.agentId !== undefined) nextPatch.agentId = patch.agentId;
    if (patch.title !== undefined) nextPatch.title = patch.title;
    if (patch.override !== undefined) {
      const override = normalizeModelOverride(patch.override);
      if (override?.modelId && !(await this.d.stores.models.get(override.modelId))) throw notFound("model", override.modelId);
      nextPatch.override = override;
    }
    if (patch.nsfw !== undefined) nextPatch.nsfw = patch.nsfw || undefined;
    // モデル設定や NSFW の印だけの変更ではサイドバーの並び順を変えない
    if (patch.agentId !== undefined || patch.title !== undefined) nextPatch.updatedAt = this.d.clock.now().toISOString();
    const updated = await this.d.stores.sessions.patch(id, nextPatch);
    if (!updated) throw notFound("session", id);
    return updated;
  }

  async deleteSession(id: string): Promise<void> {
    const s = await this.getSession(id);
    this.d.runs.abort(id);
    await this.d.stores.messages.deleteBySession(id);
    await this.d.stores.sessions.delete(id);
    this.d.hub?.publish({ agentId: s.agentId, event: { type: "session.deleted", sessionId: id } });
  }

  async listMessages(sessionId: string): Promise<ChatMessage[]> {
    await this.getSession(sessionId);
    return this.d.stores.messages.listBySession(sessionId);
  }

  // ── chat ───────────────────────────────────────────────

  async send(sessionId: string, input: UserInput, opts: { voice?: boolean } = {}): Promise<StartedRun> {
    const session = await this.getSession(sessionId);
    return this.d.executor.start({
      session,
      agent: await this.chatAgent(),
      input,
      ...(opts.voice ? { voice: true } : {}),
      override: session.override,
      fallbackMissingOverrideModel: true,
      compact: true,
      onInputConsumed: async (id) => {
        const q = this.asked.get(id);
        this.asked.delete(id);
        return q;
      },
    });
  }

  /** 音声通話中に実行中のチャットへ追加発言を差し込む。できなければ false */
  async steer(sessionId: string, input: UserInput, opts: { voice?: boolean } = {}): Promise<boolean> {
    await this.getSession(sessionId);
    const channel = this.d.runs.activeRunOf(sessionId);
    if (!channel) return false;
    input = await this.d.executor.keepImages(sessionId, input);
    const id = this.d.ids.next("inb");
    const receivedAt = this.d.clock.now().toISOString();
    this.asked.set(id, { input, receivedAt, ...(opts.voice ? { voice: true } : {}) });
    if (!(await this.d.executor.steer(sessionId, id, input, receivedAt, opts.voice))) {
      this.asked.delete(id);
      return false;
    }
    return true;
  }

  /** 入力中の下書き。送信より前に、長期記憶を探しておく */
  async draft(sessionId: string, text: string): Promise<void> {
    await this.getSession(sessionId);
    this.d.executor.draft((await this.chatAgent()).id, sessionId, text);
  }

  /** 承認のカードからの質問を、実行中の会話に足す。ふつうの発言は、実行が終わるまで送れない */
  async ask(sessionId: string, input: UserInput): Promise<string> {
    await this.getSession(sessionId);
    const channel = this.d.runs.activeRunOf(sessionId);
    input = await this.d.executor.keepImages(sessionId, input);
    const id = this.d.ids.next("inb");
    const receivedAt = this.d.clock.now().toISOString();
    this.asked.set(id, { input, receivedAt });
    if (!channel || !(await this.d.executor.steer(sessionId, id, input, receivedAt))) {
      this.asked.delete(id);
      throw conflict("実行が終わっているため、質問を送れません");
    }
    return id;
  }

  async abort(sessionId: string): Promise<{ aborted: boolean; runId?: string }> {
    await this.getSession(sessionId);
    const active = this.d.runs.activeRunOf(sessionId);
    return { aborted: this.d.runs.abort(sessionId), runId: active?.runId };
  }

  /** Bot Chat の実行も含む */
  getRun(runId: string): RunChannel | undefined {
    return this.d.runs.getRun(runId);
  }

  activeRun(sessionId: string): RunChannel | undefined {
    return this.d.runs.activeRunOf(sessionId);
  }

  /** requested を渡すと、チャット用エージェントかどうかも確かめる */
  private async chatAgent(requested?: string): Promise<AgentProfile> {
    const agents = await this.d.stores.agents.list();
    if (requested) {
      const a = agents.find((x) => x.id === requested);
      if (!a) throw notFound("agent", requested);
      if (a.kind !== "chat") throw invalid(`'${requested}' は Bot です。会話は /v1/bots/${requested}/chat で行ってください`);
      return a;
    }
    const chat = agents.find((a) => a.kind === "chat");
    if (!chat) throw invalid("チャット用エージェントがありません。POST /v1/agents で作成してください");
    return chat;
  }
}
