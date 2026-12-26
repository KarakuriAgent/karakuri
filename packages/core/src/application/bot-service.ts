import { busy, conflict, invalid, KarakuriError, notFound } from "../domain/errors.js";
import { isOutsider } from "../domain/outsider.js";
import { isPosted, MAIN_GROUP_ID, type CardActionRequest, type MessageCard, closestThinkingLevel, normalizeModelOverride, type AgentProfile, type BotState, type ChatMessage, type InboxItem, type InputImage, type MessageAuthor, type ModelOverride, type RunEvent, type Session, type ThinkingLevel, type UserInput } from "../domain/types.js";
import type { Clock, IdGenerator, AgentEngine, Logger, Stores, ToolContext, ToolResult, ToolSpec } from "../ports/index.js";
import { KeyedLock } from "../util/keyed-lock.js";
import { isLoopback } from "../util/loopback.js";
import { toReactions, withReactions } from "../util/reactions.js";
import { answerChoice, cardAccepts, closeChoices, countOpenChoices, mapCardFiles, newFileIndex } from "../util/ui-parts.js";
import { fitHistoryInMemory, planContext } from "./context-window.js";
import type { EventHub } from "./event-hub.js";
import { forModel } from "./message-format.js";
import type { MemoryService } from "./memory-service.js";
import type { NotificationService } from "./notification-service.js";
import type { PreparedRun, RunExecutor, StartedRun } from "./run-executor.js";
import type { RunRegistry } from "./run-registry.js";
import type { SpecExtras } from "./spec-builder.js";
import type { ScheduleAuthor } from "./schedule-service.js";
import { type EventAuthor, eventText, type WatchAuthor } from "./subscription-service.js";
import type { ToolService } from "./tool-service.js";

/** 1 つの発端から生まれる Bot 間メッセージ（依頼と返信の合計）の上限。分岐しても総数で止まる */
export const MAX_CHAIN_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 16_000;
/** message_agent で一度に渡せる画像 */
const MAX_MESSAGE_IMAGES = 4;
/** 選択肢の答えに添える、質問の引用の長さ */
const MAX_QUESTION_QUOTE = 200;
/** リアクションを付ける発言を、ここまでさかのぼって探す */
const REACTION_LOOKBACK = 200;
const SENDABLE_IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface BotServiceDeps {
  stores: Stores;
  engine: AgentEngine;
  executor: RunExecutor;
  memory: MemoryService;
  runs: RunRegistry;
  hub: EventHub;
  tools?: Pick<ToolService, "agentChanged">;
  notifications?: Pick<NotificationService, "finished" | "seen">;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

export interface SendResult {
  inboxId: string;
  /** started: 実行を開始 / steering: 実行中の会話に追加 / queued: 順番待ち */
  status: "started" | "steering" | "queued";
  runId?: string;
}

interface ActiveRun {
  item: InboxItem;
  /** この実行で実際に使う解決済みのモデル・思考レベル */
  resolved?: { modelId: string; thinkingLevel: ThinkingLevel };
  /** 承認カードから steer した質問 ID（未消費のまま終了したら掃除する） */
  askedIds?: Set<string>;
  run?: StartedRun;
  /** 実行が終わり、結果の記録と返信まで済んだら解決する */
  settled?: Promise<void>;
  /** ユーザーの発言が関わっているか、依頼の返信か外からの知らせで動いた。終わったら新着にする */
  notify: boolean;
  /** 途中でユーザーが発言した */
  joined?: boolean;
  /** 選択肢を出した */
  asked?: boolean;
  /** 黙って終えてよい知らせで動いた */
  maySilence?: boolean;
  /** 付けたリアクション。本文のない返信の、通知に使う */
  reacted?: string;
}

/** Bot と、一覧に出す状態 */
export type BotView = AgentProfile & { state: BotState };

const canMessage = (a: AgentProfile) => a.kind === "bot" && a.messaging !== false;

/**
 * Bot と、Bot ごとに 1 本だけ続く会話（Bot Chat）。
 * ユーザーからもほかの Bot からも、届いたものは受信箱に保存してから順に実行する。
 */
export class BotService {
  /** Bot の ID ごとに、開始・リセット・削除を直列化する。ロック中にほかの Bot のロックを待たないこと */
  private readonly lock = new KeyedLock();
  /** 送信可否の判定から保存までを直列化する（並列のツール呼び出しで上限を超えないように） */
  private readonly sendLock = new KeyedLock();
  private readonly active = new Map<string, ActiveRun>();
  /** 承認のカードから実行中の会話へ足した質問（inbox には保存せず、消費されたら履歴に残す） */
  private readonly asked = new Map<string, { input: UserInput; receivedAt: string }>();
  /** 返信の後に裏で動く記憶の更新。実行中とは扱わず、新しい実行が始まるときに中断する */
  private readonly maintenance = new Map<string, AbortController>();
  /** 音声通話中の Bot（ターン間の裏記憶整理を通話終了まで保留し、ローカル LLM の KV キャッシュを守る） */
  private readonly activeCalls = new Set<string>();
  private readonly deferredMaintenance = new Set<string>();
  /** 裏の更新は、全体で同時に 1 つだけ */
  private readonly background = new KeyedLock();
  /** すべて止めている間は、新しい実行も返信も始めない */
  private stopping = 0;

  constructor(private readonly d: BotServiceDeps) {}

  /** 起動時に呼ぶ。前回処理中だったものは失敗にし（副作用の二重実行を避ける）、待っていたものを再開する */
  async start(): Promise<void> {
    const open = await this.d.stores.inbox.listOpen();
    for (const item of open) {
      if (item.status === "running") await this.settle(item, { error: "サーバーの再起動で中断しました" });
    }
    for (const id of new Set(open.map((i) => i.agentId))) this.kick(id);
  }

  // ── bots ───────────────────────────────────────────────

  async listBots(): Promise<AgentProfile[]> {
    return (await this.d.stores.agents.list()).filter((a) => a.kind === "bot");
  }

  async getBot(id: string): Promise<AgentProfile> {
    const a = await this.d.stores.agents.get(id);
    if (!a || a.kind !== "bot") throw notFound("bot", id);
    return a;
  }

  /** Bot と、その会話・受信箱を消す。返信を待っている Bot には失敗を伝える */
  async deleteBot(id: string): Promise<void> {
    const a = await this.d.stores.agents.get(id);
    if (!a) throw notFound("agent", id);
    if (a.kind === "chat") throw conflict("チャット用エージェントは削除できません");
    await this.lock.run(id, async () => {
      this.cancelMaintenance(id);
      await this.stopAndSettle(id);
      await this.d.stores.agents.delete(id);
      await this.d.tools?.agentChanged(a, null);
      if ((await this.d.stores.settings.get()).mainBotId === id) await this.d.stores.settings.update({ mainBotId: undefined });
      const group = a.groupId ? await this.d.stores.groups.get(a.groupId) : null;
      if (group?.leadBotId === id) {
        const { leadBotId: _gone, ...rest } = group;
        await this.d.stores.groups.upsert(rest);
      }
      for (const item of await this.d.stores.inbox.listOpen(id)) await this.settle(item, { error: "宛先の Bot が削除されました" });
      const chat = await this.findChat(id);
      if (chat) {
        await this.d.stores.messages.deleteBySession(chat.id);
        await this.d.stores.sessions.delete(chat.id);
        this.d.hub.publish({ agentId: id, event: { type: "session.deleted", sessionId: chat.id } });
      }
      await this.d.stores.inbox.deleteByAgent(id);
      await this.d.memory.deleteAll(id);
    });
  }

  // ── 状態 ───────────────────────────────────────────────

  async listViews(): Promise<BotView[]> {
    return Promise.all((await this.listBots()).map((b) => this.view(b)));
  }

  async view(bot: AgentProfile): Promise<BotView> {
    return { ...bot, state: await this.state(bot.id) };
  }

  private async state(botId: string): Promise<BotState> {
    const chat = await this.findChat(botId);
    const waiting = (await this.d.stores.inbox.listOpen(botId)).filter((i) => i.status === "queued").length;
    const last = chat?.lastRun;
    const unread = !!last && (!chat.readAt || last.endedAt > chat.readAt);
    return { unread, running: this.active.has(botId), waiting, ...(unread && last.error ? { error: last.error } : {}), ...(chat?.waitingCards?.length ? { asking: true as const } : {}) };
  }

  private publishState(botId: string): void {
    this.state(botId)
      .then((state) => this.d.hub.publish({ agentId: botId, event: { type: "bot.state", state } }))
      .catch((e) => this.d.logger.error("bot state failed", { botId, error: String(e) }));
  }

  async markRead(botId: string): Promise<void> {
    await this.getBot(botId);
    const chat = await this.findChat(botId);
    if (!chat) return;
    await this.d.stores.sessions.patch(chat.id, { readAt: this.now() });
    this.publishState(botId);
  }

  /** すべての Bot を止め、順番待ちも取り消す。依頼元への返信もしない（返すと、また動き出すため） */
  async abortAll(): Promise<{ aborted: number; cancelled: number }> {
    this.stopping++;
    let aborted = 0;
    let cancelled = 0;
    const cancelQueued = async () => {
      const queued = (await this.d.stores.inbox.listOpen()).filter((i) => i.status === "queued");
      cancelled += queued.length;
      if (queued.length) await this.save(queued.map(({ images: _drop, ...i }): InboxItem => ({ ...i, status: "failed", error: "取り消しました" })));
    };
    try {
      await cancelQueued();
      for (const { id: botId } of await this.listBots()) {
        // ロックを取ると、開始の途中だったものも始まった後になる
        await this.lock.run(botId, async () => {
          if (this.active.has(botId)) aborted++;
          await this.stopAndSettle(botId);
        });
      }
      await cancelQueued(); // 止まる直前に送られたもの
    } finally {
      this.stopping--;
    }
    // 止めた直後に届いたものがあれば始める
    for (const id of new Set((await this.d.stores.inbox.listOpen()).map((i) => i.agentId))) this.kick(id);
    return { aborted, cancelled };
  }

  // ── chat ───────────────────────────────────────────────

  /** Bot Chat を返す。なければ作る */
  async getChat(botId: string): Promise<Session & { activeRunId: string | null; pending: InboxItem[] }> {
    const chat = await this.lock.run(botId, () => this.ensureChat(botId));
    const pending = (await this.d.stores.inbox.listOpen(botId)).filter((i) => i.status === "queued");
    return { ...chat, activeRunId: this.d.runs.activeRunOf(chat.id)?.runId ?? null, pending };
  }

  /** 入力中の下書き。送信より前に、長期記憶を探しておく */
  async draft(botId: string, text: string): Promise<void> {
    const bot = await this.getBot(botId);
    // 送信の間は lock が取られているので、待たない（送信の後に届いた下書きは古い）。会話がまだなければ探さない
    const chat = await this.findChat(botId);
    if (chat) this.d.executor.draft(bot.id, chat.id, text);
  }

  async listMessages(botId: string, q: { limit: number; before?: string; through?: string }): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
    await this.getBot(botId);
    const chat = await this.findChat(botId);
    if (q.through) {
      if (q.before) throw invalid("before と through は一緒に指定できません");
      const page = chat ? await this.d.stores.messages.pageThrough(chat.id, { through: q.through, limit: q.limit, context: 10 }) : null;
      if (!page) throw invalid(`through のメッセージ '${q.through}' はこの会話にありません`);
      return page;
    }
    const page = chat ? await this.d.stores.messages.page(chat.id, q) : q.before ? null : { messages: [], hasMore: false };
    if (!page) throw invalid(`before のメッセージ '${q.before}' はこの会話にありません`);
    return page;
  }

  /** ユーザーからの送信。実行中でモデル設定が同じかつ先行待ちがなければ、その会話に追加する */
  async send(botId: string, input: UserInput, opts: { override?: ModelOverride; voice?: boolean; choice?: true } = {}): Promise<SendResult> {
    return this.lock.run(botId, async () => {
      const bot = await this.getBot(botId);
      const chat = await this.ensureChat(botId);
      const target = await this.resolveTarget(bot, opts.override, false);
      if (input.images?.length && target.model && !target.model.input.includes("image")) {
        throw invalid(`モデル '${target.model.name ?? target.model.modelId}' は画像入力に対応していません`);
      }

      input = await this.d.executor.keepImages(chat.id, input);
      const hasQueuedUser = (await this.d.stores.inbox.listOpen(botId)).some((i) => i.status === "queued" && i.author.type === "user");
      const id = this.d.ids.next("inb");
      const item: InboxItem = {
        id,
        agentId: botId,
        author: { type: "user" },
        text: input.text,
        ...(input.images?.length ? { images: input.images } : {}),
        ...(target.override ? { override: target.override } : {}),
        ...(opts.voice ? { voice: true } : {}),
        ...(opts.choice ? { choice: true } : {}),
        status: "queued",
        expectsReply: false,
        chainId: id,
        createdAt: this.now(),
      };
      await this.save([item]);

      // 先行の順番待ちがなく、実行中かつ実効モデル・思考レベルが同じなら割り込む
      const active = this.active.get(botId);
      const sameTarget =
        !!active?.resolved &&
        active.resolved.modelId === target.modelId &&
        active.resolved.thinkingLevel === target.thinkingLevel;
      if (!hasQueuedUser && sameTarget && (await this.d.executor.steer(chat.id, id, input, item.createdAt, opts.voice))) {
        return { inboxId: id, status: "steering", runId: this.d.runs.activeRunOf(chat.id)?.runId };
      }

      const started = await this.startNext(botId);
      if (started?.itemId !== id) return { inboxId: id, status: "queued" };
      if (started.error) {
        this.d.notifications?.seen([id]); // 送った画面に、そのまま伝わる
        throw started.error;
      }
      return { inboxId: id, status: "started", runId: started.runId };
    });
  }

  /** 承認のカードからの質問を、実行中の会話に足す。実行中のモデル設定のまま割り込む */
  async ask(botId: string, input: UserInput): Promise<string> {
    return this.lock.run(botId, async () => {
      const chat = await this.ensureChat(botId);
      const active = this.active.get(botId);
      if (!active) throw conflict("実行が終わっているため、質問を送れません");
      input = await this.d.executor.keepImages(chat.id, input);
      const id = this.d.ids.next("inb");
      const receivedAt = this.now();
      this.asked.set(id, { input, receivedAt });
      if (!(await this.d.executor.steer(chat.id, id, input, receivedAt))) {
        this.asked.delete(id);
        throw conflict("実行が終わっているため、質問を送れません");
      }
      (active.askedIds ??= new Set()).add(id);
      return id;
    });
  }

  private async resolveTarget(bot: AgentProfile, rawOverride: ModelOverride | undefined, fallbackMissing: boolean) {
    const norm = normalizeModelOverride(rawOverride);
    let model = norm?.modelId ? await this.d.stores.models.get(norm.modelId) : null;
    let override = norm;
    if (norm?.modelId && !model) {
      if (!fallbackMissing) throw notFound("model", norm.modelId);
      override = undefined;
    }
    if (!model) model = await this.d.stores.models.get(bot.modelId);
    const modelId = model?.id ?? bot.modelId;
    const thinkingLevel = closestThinkingLevel(model ?? undefined, override?.thinkingLevel ?? bot.thinkingLevel);
    return { model, modelId, thinkingLevel, override };
  }

  /** 外のサーバーからの知らせ。実行中の会話には割り込まない。同じ購読の分が待っていれば、それにまとめて false を返す */
  async deliver(botId: string, author: WatchAuthor, uri: string): Promise<boolean> {
    return this.lock.run(botId, async () => {
      await this.ensureChat(botId);
      const waiting = (await this.d.stores.inbox.listOpen(botId)).find((i) => i.status === "queued" && i.author.type === "event" && i.author.subscriptionId === author.subscriptionId);
      if (waiting) {
        const line = `- ${uri}`;
        if (!waiting.text.split("\n").includes(line) && waiting.text.length < MAX_MESSAGE_CHARS) await this.save([{ ...waiting, text: `${waiting.text}\n${line}` }]);
        return false;
      }
      await this.enqueue(botId, await this.withSilence(botId, author), eventText(author.instruction, uri));
      return true;
    });
  }

  /** 裏で続いていた処理が終わった */
  async deliverResult(botId: string, author: EventAuthor, text: string): Promise<void> {
    await this.lock.run(botId, async () => {
      await this.ensureChat(botId);
      await this.enqueue(botId, author, text);
    });
  }

  /** 予定の時刻が来た。inboxId は先に決めてあり、もう入っていれば何もしない。mustTell は、必ずユーザーに伝えるもの（失敗など） */
  async deliverSchedule(botId: string, author: ScheduleAuthor, text: string, inboxId: string, mustTell = false): Promise<void> {
    await this.lock.run(botId, async () => {
      if (await this.d.stores.inbox.get(inboxId)) return;
      await this.ensureChat(botId);
      await this.enqueue(botId, mustTell ? author : await this.withSilence(botId, author), text, inboxId);
    });
  }

  /** プラグインからの外部イベント。ユーザーの発言とは区別する */
  async deliverPluginEvent(botId: string, author: Extract<MessageAuthor, { type: "event" }> & { pluginId: string }, text: string): Promise<string> {
    return this.lock.run(botId, async () => {
      await this.ensureChat(botId);
      const id = this.d.ids.next("inb");
      await this.enqueue(botId, await this.withSilence(botId, author), text, id);
      return id;
    });
  }

  /**
   * プラグインが、Bot の発言を会話に足す。モデルは動かさない。
   * 実行中は、道具の呼び出しと結果の間に入らないよう、終わるのを待つ。
   * notice はシステムのお知らせ。新着にも通知にもせず、モデルにも渡さない。
   * now は待たずに足す発言。notice と now はモデルに渡さないので、途中に入ってもよい
   */
  async postMessage(botId: string, author: Extract<MessageAuthor, { type: "event" }> & { pluginId: string }, text: string, card?: MessageCard, notice = false, files: Uint8Array[] = [], now = false): Promise<string> {
    for (;;) {
      const r = await this.lock.run(botId, async (): Promise<{ wait: Promise<void> } | { id: string }> => {
        if (this.stopping) throw busy("サーバーを止めているところです");
        const chat = await this.ensureChat(botId);
        const active = this.active.get(botId);
        if (active && !notice && !now) return { wait: active.settled ?? Promise.resolve() };
        if (!notice) this.cancelMaintenance(botId);
        if (card) card = await this.keepCardFiles(chat.id, card, files);
        const at = this.now();
        const message: ChatMessage = { id: this.d.ids.next("msg"), sessionId: chat.id, role: "assistant", author, parts: [{ type: "text", text }], meta: { ...(card ? { card } : {}), ...(notice ? { notice: true as const } : now ? { aside: true as const } : {}) }, createdAt: at };
        await this.d.stores.messages.append([message]);
        if (notice) {
          this.d.hub.publish({ agentId: botId, event: { type: "message.posted", sessionId: chat.id, message } });
          return { id: message.id };
        }
        await this.setWaiting(chat.id, message.id, !!card?.waiting);
        await this.d.stores.sessions.patch(chat.id, { lastRun: { status: "completed", endedAt: at }, updatedAt: at });
        this.d.hub.publish({ agentId: botId, event: { type: "message.posted", sessionId: chat.id, message } });
        this.d.notifications?.finished({ id: message.id, sessionId: chat.id, text });
        this.publishState(botId);
        this.maintain(botId, "auto");
        return { id: message.id };
      });
      if ("id" in r) return r.id;
      await r.wait;
    }
  }

  /** カードに付いてきたファイルを保存して、ID を入れる。ほかの会話のファイルは指せない */
  private async keepCardFiles(sessionId: string, card: MessageCard, files: Uint8Array[]): Promise<MessageCard> {
    const blocks = await mapCardFiles(card.blocks, async (f) => {
      const data = files[newFileIndex(f.id) ?? -1];
      if (!data) return (await this.d.stores.toolFiles.get(f.id))?.sessionId === sessionId ? f : undefined;
      const id = this.d.ids.next("file");
      await this.d.stores.toolFiles.save({ id, sessionId, name: f.name, mimeType: f.mimeType, data, createdAt: this.now() });
      return { ...f, id };
    });
    return { ...card, blocks };
  }

  /** プラグインが足した発言を、新しい方から見る */
  async listPosted(botId: string, pluginId: string, q: { limit: number; before?: string }): Promise<{ messages: ChatMessage[]; next?: string }> {
    const page = await this.listMessages(botId, q);
    return { messages: page.messages.filter((m) => isPosted(m) && m.author?.type === "event" && m.author.pluginId === pluginId), ...(page.hasMore && page.messages[0] ? { next: page.messages[0].id } : {}) };
  }

  /** プラグインが足した発言を書き換える。省いた項目は変えない。card が null ならカードを外す。notice ならシステムのお知らせに変える */
  async updatePosted(botId: string, pluginId: string, messageId: string, patch: { text?: string; card?: MessageCard | null; notice?: true }, files: Uint8Array[] = []): Promise<boolean> {
    return this.lock.run(botId, async () => {
      const m = await this.posted(botId, pluginId, messageId);
      if (!m) return false;
      const { card: old, ...meta } = m.meta;
      let card = patch.card === undefined ? old : (patch.card ? await this.keepCardFiles(m.sessionId, patch.card, files) : undefined);
      // お知らせは、返事待ちの印を出さない
      if (card?.waiting && (meta.notice || patch.notice)) card = { ...card, waiting: undefined };
      await this.replaceMessage(botId, { ...m, ...(patch.text !== undefined ? { parts: [{ type: "text", text: patch.text }] } : {}), meta: { ...meta, ...(card ? { card } : {}), ...(patch.notice ? { notice: true as const } : {}) } });
      return true;
    });
  }

  /** プラグインが足した発言を消す */
  async removePosted(botId: string, pluginId: string, messageId: string): Promise<boolean> {
    return this.lock.run(botId, async () => {
      const m = await this.posted(botId, pluginId, messageId);
      if (!m) return false;
      const chat = (await this.d.stores.sessions.get(m.sessionId))!;
      // モデルに渡す先頭がこの発言なら、次の発言に移す。なければ消さない
      if (chat.context?.startMessageId === messageId) {
        const next = (await this.d.stores.messages.around(chat.id, messageId, { before: 0, after: 1 }))?.[1];
        if (!next) return false;
        await this.d.stores.sessions.patch(chat.id, { context: { ...chat.context, startMessageId: next.id } });
      }
      await this.d.stores.messages.delete(messageId);
      await this.setWaiting(chat.id, messageId, false);
      this.d.hub.publish({ agentId: botId, event: { type: "message.removed", sessionId: chat.id, messageId } });
      this.publishState(botId);
      return true;
    });
  }

  private readonly answering = new Set<string>();

  /** 選択肢を出せない理由。出せるなら undefined（1 回の実行で 1 つだけなので、出したことにする） */
  async claimChoices(botId: string): Promise<string | undefined> {
    const a = this.active.get(botId);
    if (!a) return "この会話では選択肢のボタンを出せません。文章で聞いてください";
    if (this.activeCalls.has(botId) || a.item.voice) return "音声通話では選択肢のボタンを出せません。言葉で聞いてください";
    if (a.item.author.type === "agent" && !a.item.author.reply) return "ほかの Bot からの依頼では選択肢のボタンを出せません。聞きたいことは、返信の文章に書いてください";
    if ((await this.origin(botId))?.type === "channel") return "この相手には選択肢のボタンが見えません。文章で聞いてください";
    if (a.asked) return "選択肢はもう出しています。一度に出せるのは 1 つだけです";
    a.asked = true;
    return undefined;
  }

  /** ユーザーの発言にリアクションを付け外しする（Bot の道具） */
  async react(botId: string, r: { emoji: string; remove: boolean; quote?: string; finish: boolean }): Promise<void> {
    const a = this.active.get(botId);
    if (!a) throw invalid("この会話ではリアクションを付けられません");
    if (this.activeCalls.has(botId) || a.item.voice) throw invalid("音声通話ではリアクションを付けられません。言葉で返してください");
    if (a.item.author.type === "agent" && !a.item.author.reply) throw invalid("ほかの Bot からの依頼では、リアクションを付けられません");
    if ((await this.origin(botId))?.type === "channel") throw invalid("この相手にはリアクションが見えません。文章で返してください");
    if (r.finish && a.item.author.type !== "user" && !a.joined) throw invalid("finish は、ユーザーの発言に答えるときだけ使えます");
    await this.lock.run(botId, async () => {
      const chat = await this.findChat(botId);
      const recent = chat ? ((await this.d.stores.messages.page(chat.id, { limit: REACTION_LOOKBACK }))?.messages ?? []) : [];
      const m = recent.findLast((x) => x.role === "user" && (!x.author || x.author.type === "user") && (!r.quote || x.parts.some((p) => p.type === "text" && p.text.includes(r.quote!))));
      if (!m) throw invalid(r.quote ? "quote の文字を含むユーザーの発言が見つかりません" : "ユーザーの発言がありません");
      const old = m.meta.reactions ?? [];
      if (r.remove && !old.includes(r.emoji)) throw invalid(`その発言に ${r.emoji} は付いていません`);
      await this.replaceMessage(botId, withReactions(m, r.remove ? old.filter((x) => x !== r.emoji) : toReactions([...old, r.emoji])));
      if (!r.remove) a.reacted = r.emoji;
    });
  }

  /** プラグインが、今の会話の発言のリアクションを入れ替える */
  async setReactions(botId: string, messageId: string, reactions: string[]): Promise<boolean> {
    return this.lock.run(botId, async () => {
      const m = await this.d.stores.messages.get(messageId);
      if (!m || m.role === "tool" || m.meta.call || m.meta.notice || (await this.findChat(botId))?.id !== m.sessionId) return false;
      await this.replaceMessage(botId, withReactions(m, toReactions(reactions)));
      return true;
    });
  }

  /** ほかにも答えを待っている質問があれば、どれへの答えか分かるように、質問を引用する */
  private async choiceText(sessionId: string, m: ChatMessage, option: string): Promise<string> {
    let open = 0;
    for (const id of (await this.d.stores.sessions.get(sessionId))?.waitingCards ?? []) {
      const card = (await this.d.stores.messages.get(id))?.meta.card;
      if (card) open += countOpenChoices(card);
    }
    if (open < 2) return option;
    // 道具の質問はカードの中に、プラグインの質問は発言の本文にある
    const asked = m.meta.card!.blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
    const question = (asked.length ? asked : m.parts.flatMap((p) => (p.type === "text" ? [p.text] : []))).join(" ").replace(/\s+/g, " ").trim();
    if (!question) return option;
    const chars = [...question];
    return `> ${chars.length > MAX_QUESTION_QUOTE ? `${chars.slice(0, MAX_QUESTION_QUOTE).join("")}…` : question}\n\n${option}`;
  }

  /** ユーザーが書いて発言したので、待っていた選択肢をすべて閉じる */
  private async closeChoices(botId: string, sessionId: string, text: string): Promise<void> {
    for (const id of (await this.d.stores.sessions.get(sessionId))?.waitingCards ?? []) {
      const m = await this.d.stores.messages.get(id);
      const card = m?.meta.card && closeChoices(m.meta.card, text);
      if (m && card) await this.replaceMessage(botId, { ...m, meta: { ...m.meta, card } });
    }
  }

  /** カードの操作を確かめる。選択肢はここで送り、ほかはプラグインに渡す分を返す */
  async cardAction(messageId: string, req: CardActionRequest): Promise<{ pluginId: string; botId: string } | undefined> {
    const m = await this.d.stores.messages.get(messageId);
    const card = m?.meta.card;
    const chat = m && (await this.d.stores.sessions.get(m.sessionId));
    if (!m || !card || chat?.kind !== "bot") throw notFound("card", messageId);
    if (!cardAccepts(card.blocks, req) || this.answering.has(messageId)) throw conflict("このカードの操作は、もう使えません");
    if (!("say" in req)) {
      if (m.author?.type !== "event" || !m.author.pluginId) throw notFound("card", messageId);
      return { pluginId: m.author.pluginId, botId: chat.agentId };
    }
    this.answering.add(messageId);
    try {
      const text = await this.choiceText(chat.id, m, req.say);
      await this.send(chat.agentId, { text }, { choice: true });
      // 閉じるのは、押したものだけ
      await this.lock.run(chat.agentId, async () => {
        const now = await this.d.stores.messages.get(messageId);
        const answered = now?.meta.card && answerChoice(now.meta.card, req.say);
        if (now && answered) await this.replaceMessage(chat.agentId, { ...now, meta: { ...now.meta, card: answered } });
      });
    } finally {
      this.answering.delete(messageId);
    }
    return undefined;
  }

  /** 今の会話にある、そのプラグインの発言 */
  private async posted(botId: string, pluginId: string, messageId: string): Promise<ChatMessage | undefined> {
    const m = await this.d.stores.messages.get(messageId);
    if (!m || !isPosted(m) || m.author?.type !== "event" || m.author.pluginId !== pluginId) return undefined;
    return (await this.findChat(botId))?.id === m.sessionId ? m : undefined;
  }

  /** 会話の発言を書き換えて、画面に伝える */
  private async replaceMessage(botId: string, message: ChatMessage): Promise<void> {
    await this.d.stores.messages.append([message]); // 同じ ID なら、元の位置のまま置き換わる
    await this.setWaiting(message.sessionId, message.id, !!message.meta.card?.waiting);
    // 実行中なら、その実行のイベントと順番が入れ替わらないよう、同じ流れに載せる
    const run = this.d.runs.activeRunOf(message.sessionId);
    if (run) run.publish({ type: "message.updated", runId: run.runId, message });
    else this.d.hub.publish({ agentId: botId, event: { type: "message.updated", sessionId: message.sessionId, message } });
    this.publishState(botId);
  }

  private async setWaiting(sessionId: string, messageId: string, waiting: boolean): Promise<void> {
    const old = (await this.d.stores.sessions.get(sessionId))?.waitingCards ?? [];
    if (old.includes(messageId) === waiting) return;
    await this.d.stores.sessions.patch(sessionId, { waitingCards: waiting ? [...old, messageId] : old.filter((x) => x !== messageId) });
  }

  /** 外部チャット窓口（プラグイン）から届いたメッセージ */
  async sendChannelMessage(botId: string, author: Extract<MessageAuthor, { type: "channel" }>, input: UserInput): Promise<SendResult> {
    return this.lock.run(botId, async () => {
      await this.ensureChat(botId);
      const id = this.d.ids.next("inb");
      const item: InboxItem = {
        id,
        agentId: botId,
        author,
        text: input.text,
        ...(input.images?.length ? { images: input.images } : {}),
        status: "queued",
        expectsReply: false,
        chainId: id,
        createdAt: this.now(),
      };
      await this.save([item]);
      const started = await this.startNext(botId);
      if (started?.itemId !== id) return { inboxId: id, status: "queued" };
      if (started.error) throw started.error;
      return { inboxId: id, status: "started", runId: started.runId };
    });
  }

  /** 予定や外からの知らせ・外部チャット窓口をきっかけに動いていて、ユーザーが関わっていないか。ほかの Bot からの依頼は、発端までたどる */
  async unattended(botId: string): Promise<boolean> {
    if (this.active.get(botId)?.joined) return false;
    const type = (await this.origin(botId))?.type;
    return type === "event" || type === "channel";
  }

  /** 予定が直接動かしている実行なら、その予定の id。ほかの Bot を介したものは含まない */
  runningSchedule(botId: string): string | undefined {
    const author = this.active.get(botId)?.item.author;
    return author?.type === "event" ? author.scheduleId : undefined;
  }

  /** 今の実行のきっかけ（連鎖のはじめの相手）。実行中でなければ undefined */
  async origin(botId: string): Promise<MessageAuthor | undefined> {
    const a = this.active.get(botId);
    if (!a) return undefined;
    return ((await this.d.stores.inbox.get(a.item.chainId)) ?? a.item).author;
  }

  /** そのグループのメインの Bot。決めていなければ undefined */
  private async mainOf(bot: AgentProfile): Promise<AgentProfile | undefined> {
    const id = bot.groupId === MAIN_GROUP_ID ? (await this.d.stores.settings.get()).mainBotId : bot.groupId ? (await this.d.stores.groups.get(bot.groupId))?.leadBotId : undefined;
    const main = id ? await this.d.stores.agents.get(id) : null;
    return main?.kind === "bot" && main.groupId === bot.groupId ? main : undefined;
  }

  /** 自動の知らせに、黙って終えてよい決まりを添える。メインの Bot は知らせる役なので、添えない */
  private async withSilence(botId: string, author: EventAuthor): Promise<EventAuthor> {
    const bot = await this.getBot(botId);
    const main = await this.mainOf(bot);
    if (main?.id === bot.id) return author;
    return { ...author, silence: main && canMessage(bot) && canMessage(main) ? { reportTo: { id: main.id, name: main.name } } : {} };
  }

  private async enqueue(botId: string, author: EventAuthor, text: string, id = this.d.ids.next("inb")): Promise<void> {
    await this.save([{ id, agentId: botId, author, text, status: "queued", expectsReply: false, chainId: id, createdAt: this.now() }]);
    await this.startNext(botId);
  }

  /** 今の実行だけを止める。順番待ちのものは続けて実行される */
  async abort(botId: string): Promise<{ aborted: boolean; runId?: string }> {
    await this.getBot(botId);
    const chat = await this.findChat(botId);
    if (!chat) return { aborted: false };
    const runId = this.d.runs.activeRunOf(chat.id)?.runId;
    return { aborted: this.d.runs.abort(chat.id), runId };
  }

  /** すぐに記憶を更新して、会話を切り詰める。返信後の自動更新と同じく裏で動く */
  async refreshMemory(botId: string): Promise<void> {
    await this.lock.run(botId, async () => {
      const bot = await this.getBot(botId);
      if (this.active.has(botId)) throw busy(`Bot '${botId}' は実行中です`);
      const chat = await this.ensureChat(botId);
      if (!(await this.prepare(bot, chat.id)).history.length) throw invalid("会話がまだありません");
      this.cancelMaintenance(botId);
      this.maintain(botId, "manual");
    });
  }

  /** 会話を最初からにする。今やっていることの記憶も外れる。Bot の設定と順番待ちのメッセージは残る */
  async reset(botId: string): Promise<void> {
    await this.lock.run(botId, async () => {
      const chat = await this.ensureChat(botId);
      this.cancelMaintenance(botId);
      await this.stopAndSettle(botId);
      await this.d.stores.messages.deleteBySession(chat.id);
      await this.d.stores.sessions.patch(chat.id, { context: undefined, lastRun: undefined, waitingCards: undefined, updatedAt: this.now() });
      await this.d.memory.clear(botId);
      this.d.hub.publish({ agentId: botId, event: { type: "chat.reset", sessionId: chat.id } });
      this.publishState(botId);
    });
    this.kick(botId);
  }

  private async findChat(botId: string): Promise<Session | undefined> {
    return (await this.d.stores.sessions.listByAgent(botId)).find((s) => s.kind === "bot");
  }

  /** lock の中で呼ぶ */
  private async ensureChat(botId: string): Promise<Session> {
    await this.getBot(botId);
    const found = await this.findChat(botId);
    if (found) return found;
    const now = this.now();
    return this.d.stores.sessions.upsert({ id: this.d.ids.next("ses"), kind: "bot", agentId: botId, createdAt: now, updatedAt: now });
  }

  // ── 実行 ───────────────────────────────────────────────

  /** 待たずに次の実行を始める。なければ、必要に応じて記憶を更新する */
  private kick(botId: string): void {
    this.lock
      .run(botId, () => this.startNext(botId))
      .then((started) => {
        if (!started) this.maintain(botId, "auto");
      })
      .catch((e) => this.d.logger.error("bot dispatch failed", { botId, error: String(e) }));
  }

  /** 実行中でなければ、受信箱の次の 1 件を始める（ユーザーのものが先）。lock の中で呼ぶ */
  private async startNext(botId: string): Promise<{ itemId: string; runId?: string; error?: Error } | undefined> {
    const bot = await this.d.stores.agents.get(botId);
    if (bot?.kind !== "bot" || this.active.has(botId) || this.stopping) return;
    const queued = (await this.d.stores.inbox.listOpen(botId)).filter((i) => i.status === "queued");
    const next = queued.find((i) => i.author.type === "user") ?? queued[0];
    if (!next) return;

    const chat = await this.ensureChat(botId);
    const target = await this.resolveTarget(bot, next.override, true);
    const item: InboxItem = { ...next, status: "running" };
    // 連鎖のはじめまでたどって、本人以外が発端かを決める
    const root = ((await this.d.stores.inbox.get(item.chainId)) ?? item).author;
    // 自動の知らせで動いた Bot からの報告は、メインの Bot がユーザーに知らせる
    const reported = item.author.type === "agent" && root.type === "event" && (await this.mainOf(bot))?.id === botId;
    const active: ActiveRun = {
      item,
      resolved: { modelId: target.modelId, thinkingLevel: target.thinkingLevel },
      notify: item.author.type !== "agent" || item.author.reply || reported,
      ...(item.author.type === "event" && item.author.silence ? { maySilence: true } : {}),
    };
    this.cancelMaintenance(botId); // 返信を優先する。更新は次の返信の後にやり直す
    this.active.set(botId, active);
    try {
      await this.save([item]);
      const temporaryModel = target.modelId !== bot.modelId;
      if (item.author.type === "user" && !item.choice) await this.closeChoices(botId, chat.id, item.text);
      const run = await this.d.executor.start({
        session: chat,
        agent: bot,
        input: { text: item.text, images: item.images },
        author: item.author,
        fromOutsider: isOutsider(root),
        origin: root,
        receivedAt: item.createdAt,
        ...(item.voice ? { voice: true } : {}),
        override: target.override,
        fallbackMissingOverrideModel: true,
        extras: () => this.extras(bot, item),
        ...(temporaryModel
          ? {
              // 一時的なモデル変更では DB のコンテキスト・中期記憶を壊さないよう、この実行に渡す履歴だけを一時スライスする
              sliceHistory: (p, text) => fitHistoryInMemory({ ...p, context: p.session.context }, text),
            }
          : {
              fit: {
                needed: (p, text) => planContext({ ...p, context: p.session.context }, text).hard,
                run: async (signal, prepare) => {
                  await this.d.memory.updateFromChat({ agentId: botId, trigger: "forced", prepare, signal, commit: (apply) => apply() });
                },
              },
            }),
        maySilence: () => !!active.maySilence && !active.joined,
        onInputConsumed: (id) => this.consume(id, active, chat.id),
        onCard: async (m) => {
          await this.setWaiting(chat.id, m.id, true);
          this.publishState(botId);
        },
      });
      active.run = run;
      active.settled = run.done
        .then(
          (r) => this.finish(active, chat.id, run.runId, outcomeOf(r)),
          (e) => this.finish(active, chat.id, run.runId, { error: String(e) }),
        )
        .catch((e) => this.d.logger.error("bot settle failed", { botId, runId: run.runId, error: String(e) }))
        .finally(() => {
          for (const id of active.askedIds ?? []) this.asked.delete(id);
          this.active.delete(botId);
          this.publishState(botId);
          this.kick(botId);
        });
      return { itemId: item.id, runId: run.runId };
    } catch (e) {
      // モデルが見つからないなど、開始できなかった場合
      for (const id of active.askedIds ?? []) this.asked.delete(id);
      this.active.delete(botId);
      await this.finish(active, chat.id, undefined, { error: (e as Error).message });
      this.kick(botId);
      return { itemId: item.id, error: e as Error };
    }
  }

  /** steer した入力が会話に入った */
  private async consume(inboxId: string, active: ActiveRun, sessionId: string): Promise<{ input: UserInput; receivedAt: string; voice?: boolean } | undefined> {
    const asked = this.asked.get(inboxId);
    if (asked) {
      this.asked.delete(inboxId);
      active.askedIds?.delete(inboxId);
      active.notify = true;
      active.joined = true;
      await this.closeChoices(active.item.agentId, sessionId, asked.input.text);
      return asked;
    }
    const item = await this.d.stores.inbox.get(inboxId);
    if (!item || item.status !== "queued") return undefined;
    const { images, ...rest } = item;
    active.notify = true;
    active.joined = true;
    await this.save([{ ...rest, status: "done", runId: active.run?.runId }]);
    if (!item.choice) await this.closeChoices(item.agentId, sessionId, item.text);
    return { input: { text: item.text, images }, receivedAt: item.createdAt, ...(item.voice ? { voice: true } : {}) };
  }

  private async finish(active: ActiveRun, sessionId: string, runId: string | undefined, r: Outcome): Promise<void> {
    if (active.notify && !r.aborted && !r.silent) {
      await this.d.stores.sessions.patch(sessionId, {
        lastRun: { ...(runId ? { runId } : {}), status: r.error ? "failed" : "completed", endedAt: this.now(), ...(r.error ? { error: r.error } : {}) },
      });
      this.d.notifications?.finished({ id: runId ?? active.item.id, sessionId, text: r.text || (active.reacted && `${active.reacted} リアクションを付けました`), error: r.error });
    }
    await this.settle({ ...active.item, ...(runId ? { runId } : {}) }, r);
    this.publishState(active.item.agentId);
  }

  /** 結果を記録し、必要なら送信元に返信する（同じトランザクション） */
  private async settle(item: InboxItem, result: Outcome): Promise<void> {
    const { images: _drop, ...rest } = item;
    const done: InboxItem = { ...rest, status: result.error ? "failed" : "done", ...(result.error ? { error: result.error } : {}), ...(result.silent ? { silent: true } : {}) };
    const to = item.author.type === "agent" && item.expectsReply && !this.stopping ? await this.d.stores.agents.get(item.author.agentId) : null;
    if (to?.kind !== "bot") return this.save([done]);

    const self = await this.d.stores.agents.get(item.agentId);
    const body = result.error ? `依頼を処理できませんでした: ${result.error}` : result.text || "（本文のない応答でした）";
    const reply: InboxItem = {
      id: this.d.ids.next("inb"),
      agentId: to.id,
      author: { type: "agent", agentId: item.agentId, name: self?.name ?? item.agentId, reply: true },
      text: body.length > MAX_MESSAGE_CHARS ? `${body.slice(0, MAX_MESSAGE_CHARS)}\n（長いため以降を省略）` : body,
      status: "queued",
      expectsReply: false, // 返信への返信はしない
      chainId: item.chainId,
      createdAt: this.now(),
    };
    await this.save([done, reply]);
    this.kick(to.id);
  }

  /** lock の中で呼ぶ。止めてから、記録が済むまで待つ */
  private async stopAndSettle(botId: string): Promise<void> {
    const a = this.active.get(botId);
    if (!a?.run) return;
    this.d.runs.abort(a.run.sessionId);
    await a.settled;
  }

  private async save(items: InboxItem[]): Promise<void> {
    await this.d.stores.inbox.save(items);
    for (const { images: _omit, ...item } of items) this.d.hub.publish({ agentId: item.agentId, event: { type: "inbox.updated", item } });
    for (const id of new Set(items.map((i) => i.agentId))) this.publishState(id);
  }

  private now(): string {
    return this.d.clock.now().toISOString();
  }

  // ── 記憶 ───────────────────────────────────────────────

  /** 普段の返信でも記憶の更新でも、まったく同じプロンプトになるようにする（キャッシュを使うため） */
  private async extras(bot: AgentProfile, current?: InboxItem): Promise<SpecExtras> {
    const messaging = await this.messagingExtras(bot, current);
    const memory = await this.d.memory.prompt(bot.id);
    return { ...messaging, prompt: [messaging.prompt, memory].filter(Boolean).join("\n\n") };
  }

  private prepare(bot: AgentProfile, sessionId: string): Promise<PreparedRun> {
    return this.d.executor.prepare({ sessionId, agent: bot, extras: () => this.extras(bot) });
  }

  private cancelMaintenance(botId: string): void {
    this.maintenance.get(botId)?.abort();
    this.maintenance.delete(botId);
  }

  /** Bot がいま処理している実行の連鎖（発端のメッセージ ID）。別の実行なら undefined */
  chainOfRun(botId: string, runId: string): string | undefined {
    const a = this.active.get(botId);
    return a?.run?.runId === runId ? a.item.chainId : undefined;
  }

  /** 音声通話の開始・終了を知らせる。通話中は裏の自動記憶整理を保留し、終話後にまとめて走らせる */
  setCallActive(botId: string, active: boolean): void {
    if (active) {
      this.activeCalls.add(botId);
      this.cancelMaintenance(botId);
    } else {
      this.activeCalls.delete(botId);
      if (this.deferredMaintenance.delete(botId)) {
        this.maintain(botId, "auto");
      }
    }
  }

  /** 会話が長くなっていれば（manual なら必ず）、裏で記憶を更新して切り詰める */
  private maintain(botId: string, trigger: "auto" | "manual"): void {
    if (trigger === "auto" && this.activeCalls.has(botId)) {
      this.deferredMaintenance.add(botId);
      return;
    }
    if (this.active.has(botId) || this.maintenance.has(botId) || this.stopping) return;
    const ac = new AbortController();
    const { signal } = ac;
    this.maintenance.set(botId, ac);
    this.background
      .run("memory", async () => {
        await this.d.runs.whenIdle(signal);
        if (signal.aborted) return;
        const bot = await this.d.stores.agents.get(botId);
        const chat = await this.findChat(botId);
        if (bot?.kind !== "bot" || !chat) return;
        if (trigger === "auto") {
          const p = await this.prepare(bot, chat.id);
          if (!planContext({ ...p, context: p.session.context }).soft) return;
        }
        const result = await this.d.memory.updateFromChat({
          agentId: botId,
          trigger,
          signal,
          prepare: () => this.prepare(bot, chat.id),
          // ロックの中で確かめるので、実行の開始と重ならない
          commit: (apply) => this.lock.run(botId, async () => (signal.aborted || this.active.has(botId) ? false : apply())),
        });
        if (result === "applied") await this.warmUp(await this.prepare(bot, chat.id), signal);
      })
      .catch((e) => this.d.logger.error("memory maintenance failed", { botId, error: String(e) }))
      .finally(() => {
        if (this.maintenance.get(botId) === ac) this.maintenance.delete(botId);
      });
  }

  /** 切り詰めた後の会話を先に読み込ませ、次の返信を待たせない。料金のかからないローカルのモデルだけ */
  private async warmUp(p: PreparedRun, signal: AbortSignal): Promise<void> {
    if (signal.aborted || !isLoopback(p.spec.provider.baseUrl)) return;
    const handle = this.d.engine.start({
      runId: this.d.ids.next("wrm"),
      sessionId: p.session.id,
      spec: { ...p.spec, params: { ...p.spec.params, maxTokens: 1 }, hooks: {} },
      history: p.history.map((m) => forModel(m, p.timezone)),
      input: { text: "<message" },
    });
    const onAbort = () => handle.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    await handle.done; // 失敗しても、次の返信で読み込まれるだけ
    signal.removeEventListener("abort", onAbort);
  }

  // ── Bot 間の送信 ───────────────────────────────────────

  private async messagingExtras(bot: AgentProfile, current?: InboxItem): Promise<SpecExtras> {
    if (!canMessage(bot)) return {};
    const peers = (await this.listBots()).filter((b) => b.id !== bot.id && b.groupId === bot.groupId && canMessage(b));
    if (!peers.length) return {};
    const roster = peers.map((p) => `- ${p.id}: ${p.name}${p.description ? ` — ${p.description}` : ""}`).join("\n");
    return {
      tools: [this.messageTool(bot, current)],
      prompt: [
        `あなたは「${bot.name}」(id: ${bot.id}) です。message_agent ツールで、次の Bot にメッセージを送れます。`,
        roster,
        "相手にあなたの会話は見えません。必要な背景は本文に含めてください。",
        "ほかの Bot から依頼を受けたターンでは、あなたの最終回答がそのまま相手に届きます。",
      ].join("\n"),
    };
  }

  private messageTool(bot: AgentProfile, current?: InboxItem): ToolSpec {
    return {
      name: "message_agent",
      label: "Bot にメッセージ",
      description:
        "ほかの Bot にメッセージを送る。非同期なので結果はすぐには返らない。返信は後で新しいメッセージとして届くので、待たずにこのターンを終えること。",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", description: "宛先の Bot の id" },
          message: { type: "string", description: `相手に伝える本文（${MAX_MESSAGE_CHARS} 文字まで）` },
          expects_reply: { type: "boolean", description: "false なら通知だけで、返信を受け取らない。省略時は true" },
          files: { type: "array", items: { type: "string" }, maxItems: MAX_MESSAGE_IMAGES, description: "一緒に渡す画像の ID（この会話の <attachment> の id か、道具の結果に書かれた ID）" },
        },
        required: ["target", "message"],
      },
      execute: async (args, ctx) => {
        const a = args as { target: string; message: string; expects_reply?: boolean; files?: unknown };
        try {
          if (!current) throw invalid("今は送信できません");
          const images = await imagesFor(a.files, ctx);
          const to = await this.sendLock.run("send", () => this.sendToBot(bot, current, a.target, a.message, a.expects_reply ?? true, images));
          return text(
            a.expects_reply === false ? `${to.name} に送信しました。返信は届きません。` : `${to.name} に送信しました。返信は後で届くので、待たずにこのターンを終えてください。`,
          );
        } catch (e) {
          if (e instanceof KarakuriError) return { ...text(`送信していません: ${e.message}`), isError: true };
          throw e;
        }
      },
    };
  }

  private async sendToBot(from: AgentProfile, current: InboxItem, target: string, message: string, expectsReply: boolean, images: InputImage[]): Promise<AgentProfile> {
    const body = message.trim();
    if (!body) throw invalid("本文が空です");
    if (body.length > MAX_MESSAGE_CHARS) throw invalid(`本文が長すぎます（${MAX_MESSAGE_CHARS} 文字まで）`);

    const want = target.trim().replace(/^@/, "").toLowerCase();
    // 実行中に設定が変わることがあるので、今のグループで判断する。範囲外の Bot は、いることも知らせない
    const self = await this.getBot(from.id);
    if (!canMessage(self)) throw invalid("今は送信できません");
    const bots = (await this.listBots()).filter((b) => b.groupId === self.groupId && canMessage(b));
    const byId = bots.filter((b) => b.id.toLowerCase() === want);
    const hits = byId.length ? byId : bots.filter((b) => b.name.toLowerCase() === want);
    const to = hits[0];
    if (!to) throw invalid(`'${target}' という宛先はありません`);
    if (hits.length > 1) throw invalid(`'${target}' に当てはまる Bot が複数あります。id で指定してください`);
    if (to.id === from.id) throw invalid("自分自身には送れません");
    if (current.expectsReply && current.author.type === "agent" && current.author.agentId === to.id) {
      throw invalid("この相手にはあなたの最終回答がそのまま届きます。伝えたいことは最終回答に書いてください");
    }
    if (images.length) {
      const { model } = await this.resolveTarget(to, undefined, true);
      if (model && !model.input.includes("image")) throw invalid(`${to.name} のモデルは画像を読めないので、画像は渡せません。files を外し、必要なことは本文に書いてください`);
    }

    // 発端そのもの（ユーザーのメッセージ）は数えない
    const chain = (await this.d.stores.inbox.listByChain(current.chainId)).filter((i) => i.author.type === "agent");
    if (chain.length >= MAX_CHAIN_MESSAGES) {
      throw invalid(`Bot 同士のやりとりが上限（${MAX_CHAIN_MESSAGES} 件）に達しました。再試行せず、今の状況をまとめて終えてください`);
    }
    // 画像を付け忘れて送り直すことがあるので、画像があるときは同じ本文でも通す（回数は上の上限で止まる）
    if (!images.length && chain.some((i) => i.agentId === to.id && i.author.type === "agent" && i.author.agentId === from.id && !i.author.reply && i.text === body)) {
      throw invalid("同じ内容は送信済みです。もう一度送る必要はありません。返信は後で届くので、ツールを使わずにこのターンを終えてください");
    }

    const author: MessageAuthor = { type: "agent", agentId: from.id, name: from.name, reply: false, expectsReply };
    await this.save([
      { id: this.d.ids.next("inb"), agentId: to.id, author, text: body, ...(images.length ? { images } : {}), status: "queued", expectsReply, chainId: current.chainId, createdAt: this.now() },
    ]);
    this.kick(to.id);
    return to;
  }
}

/** 渡す画像を読む。ID は、相手の会話に入るときに付け直す */
async function imagesFor(files: unknown, ctx: ToolContext): Promise<InputImage[]> {
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files) || files.some((x) => typeof x !== "string")) throw invalid("files は画像の ID の配列で指定してください");
  if (files.length > MAX_MESSAGE_IMAGES) throw invalid(`files は ${MAX_MESSAGE_IMAGES} 個までにしてください`);
  const out: InputImage[] = [];
  for (const id of files as string[]) {
    const f = await ctx.file?.(id);
    if (!f || !SENDABLE_IMAGES.has(f.mimeType)) throw invalid(`画像 '${id}' が見つかりません。この会話にある PNG・JPEG・WebP・GIF の画像の ID だけを使えます`);
    out.push({ mimeType: f.mimeType, data: Buffer.from(f.data).toString("base64") });
  }
  return out;
}

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

interface Outcome {
  text?: string;
  error?: string;
  aborted?: boolean;
  /** 知らせることがなく、黙って終えた */
  silent?: boolean;
}

function outcomeOf(r: { messages: ChatMessage[]; events: RunEvent[] }): Outcome {
  const end = r.events.at(-1);
  if (end?.type === "run.failed") return { error: end.aborted ? "ユーザーが中断しました" : end.error, aborted: end.aborted };
  const last = r.messages.filter((m) => m.role === "assistant").at(-1);
  if (last?.meta.silent || last?.meta.quiet) return { silent: true };
  // 選択肢を出して終えたときは、質問も伝える（通知の本文になる）
  const asked = last?.meta.card?.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])) ?? [];
  return { text: [...(last?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])) ?? []), ...asked].join("\n").trim() };
}
