import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  externalText,
  invalid,
  isOutsider,
  isDisplayOnly,
  isPosted,
  KarakuriError,
  KeyedLock,
  sanitizeCard,
  type MessageCard,
  type BotService,
  type CallModel,
  type ChatMessage,
  type ModelConfig,
  type Clock,
  type EventHub,
  type Logger,
  type PluginDedupeRepo,
  type PluginKvRepo,
  type NotificationService,
  type PluginToolService,
  type SecretStore,
  type ServerEvent,
  type ToolDriver,
} from "@karakuri/core";
import type {
  ChannelMessageInput,
  ChannelMessageResult,
  PluginBotsFacade,
  PluginBotSummary,
  PluginCapability,
  PluginEventInput,
  PluginEventResult,
  PluginCard,
  PluginPostInput,
  PluginPostResult,
  PluginPostUpdate,
  PluginEventsFacade,
  PluginHistoryQuery,
  PluginHistoryResult,
  PluginKv,
  PluginMessage,
  PluginModelsFacade,
  PluginToolsFacade,
  PluginModelSummary,
  PluginSecrets,
  PluginStorage,
} from "@karakuri/plugin-sdk";
import { resolveInsideDir } from "./manifest.js";

const MAX_KV_VALUE_BYTES = 1024 * 1024;
const DEDUPE_TTL_MS = 24 * 60 * 60_000;
const EVENT_RATE_WINDOW_MS = 60 * 60_000;
const MAX_POSTS_PER_HOUR = 60;
const MAX_POST_CHARS = 32_000;
const MAX_EVENTS_PER_HOUR = 20;
const HISTORY_PAGE = 100;
/** 道具の結果ばかりが続いても、読みすぎないための上限 */
const HISTORY_MAX_PAGES = 10;
const GENERATE_DEFAULT_TOKENS = 2000;
const GENERATE_MAX_TOKENS = 32_000;
const GENERATE_TIMEOUT_MS = 10 * 60_000;

export const pluginSecretRef = (pluginId: string, name: string) => `plugin:${pluginId}:${name}`;

function requireCap(pluginId: string, granted: ReadonlySet<PluginCapability>, cap: PluginCapability): void {
  if (!granted.has(cap)) {
    throw invalid(`プラグイン '${pluginId}' には '${cap}' 権限がありません`);
  }
}

function requireAnyCap(pluginId: string, granted: ReadonlySet<PluginCapability>, caps: PluginCapability[]): void {
  if (!caps.some((c) => granted.has(c))) {
    throw invalid(`プラグイン '${pluginId}' には ${caps.join(" / ")} のいずれかの権限が必要です`);
  }
}

export function createPluginStorage(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  getKvRepo: () => PluginKvRepo | undefined,
  dataRoot: string,
  clock: Clock,
): PluginStorage {
  const dir = join(dataRoot, pluginId);
  const ensureDir = () => {
    requireCap(pluginId, granted, "storage");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  };
  const kv: PluginKv = {
    async get<T = unknown>(key: string) {
      requireCap(pluginId, granted, "storage");
      if (!key) throw invalid("キーを指定してください");
      const repo = getKvRepo();
      if (!repo) throw invalid("プラグイン用 KVS が利用できません");
      const found = await repo.get(pluginId, key);
      return found?.value as T | undefined;
    },
    async set(key: string, value: unknown) {
      requireCap(pluginId, granted, "storage");
      if (!key || key.length > 500) throw invalid("キーは 1〜500 文字にしてください");
      const serialized = JSON.stringify(value);
      if (serialized === undefined) throw invalid("JSON に変換できない値は保存できません");
      if (Buffer.byteLength(serialized, "utf8") > MAX_KV_VALUE_BYTES) {
        throw invalid("1 つの値は 1 MB までです");
      }
      const repo = getKvRepo();
      if (!repo) throw invalid("プラグイン用 KVS が利用できません");
      await repo.set(pluginId, key, value, clock.now().toISOString());
    },
    async delete(key: string) {
      requireCap(pluginId, granted, "storage");
      const repo = getKvRepo();
      if (!repo) throw invalid("プラグイン用 KVS が利用できません");
      return repo.delete(pluginId, key);
    },
    async list(prefix?: string) {
      requireCap(pluginId, granted, "storage");
      const repo = getKvRepo();
      if (!repo) throw invalid("プラグイン用 KVS が利用できません");
      return repo.list(pluginId, prefix);
    },
  };
  return {
    kv,
    get dir() {
      return ensureDir();
    },
    resolvePath(rel: string) {
      return resolveInsideDir(ensureDir(), rel);
    },
  };
}

/** プラグインが ctx.secrets に保存した名前の控え。アンインストールで消すために使う（秘密の保管庫は名前で一覧できない） */
export const PLUGIN_SECRET_INDEX_NS = (pluginId: string) => `__secrets:${pluginId}`;
const SECRET_INDEX_KEY = "names";

export async function pluginSecretNames(kv: PluginKvRepo | undefined, pluginId: string): Promise<string[]> {
  const v = (await kv?.get(PLUGIN_SECRET_INDEX_NS(pluginId), SECRET_INDEX_KEY))?.value;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function createPluginSecrets(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  getSecrets: () => SecretStore | undefined,
  getKvRepo: () => PluginKvRepo | undefined,
  clock: Clock,
): PluginSecrets {
  const ref = (name: string) => {
    requireCap(pluginId, granted, "secrets");
    if (!name || name.length > 200 || !/^[A-Za-z0-9._-]+$/.test(name)) {
      throw invalid("秘密の名前は英数字と . _ - のみで指定してください");
    }
    return pluginSecretRef(pluginId, name);
  };
  const store = () => {
    const s = getSecrets();
    if (!s) throw invalid("SecretStore が利用できません");
    return s;
  };
  const remember = async (name: string, keep: boolean) => {
    const kv = getKvRepo();
    if (!kv) return;
    const names = new Set(await pluginSecretNames(kv, pluginId));
    if (keep === names.has(name)) return;
    if (keep) names.add(name);
    else names.delete(name);
    await kv.set(PLUGIN_SECRET_INDEX_NS(pluginId), SECRET_INDEX_KEY, [...names].sort(), clock.now().toISOString());
  };
  return {
    get: async (name) => store().get(ref(name)),
    set: async (name, value) => {
      await store().set(ref(name), value);
      await remember(name, true);
    },
    delete: async (name) => {
      await store().delete(ref(name));
      await remember(name, false);
    },
    has: async (name) => store().has(ref(name)),
  };
}

export interface RuntimeServices {
  bots: Pick<BotService, "listBots" | "deliverPluginEvent" | "postMessage" | "updatePosted" | "removePosted" | "setReactions" | "listPosted" | "sendChannelMessage" | "listMessages">;
  /** 登録したモデルと、それを 1 回だけ使う口 */
  models?: { list(): Promise<ModelConfig[]>; generate: CallModel };
  /** 登録した道具を、プラグインの権限で呼ぶ口 */
  pluginTools?: Pick<PluginToolService, "list" | "call" | "result" | "stop">;
  hub: EventHub;
  dedupe?: PluginDedupeRepo;
  notifications?: Pick<NotificationService, "wasSeen">;
  clock: Clock;
  /** 起動後にプラグインを動的追加・削除・設定更新したときに ToolService へ反映する口 */
  tools?: {
    registerDriver(driver: ToolDriver): void;
    unregisterDriver(kind: string): void | Promise<void>;
    ensurePluginProvider(driver: ToolDriver): Promise<void>;
    refreshByKind(kind: string): Promise<{ refreshed: number; errors: string[] }>;
  };
}

export function createPluginBotsFacade(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  allowedBots: ReadonlySet<string> | undefined,
  getRuntime: () => RuntimeServices | undefined,
  /** 登録した部品を、本体の部品に直す */
  expand: (blocks: unknown) => Promise<unknown>,
): PluginBotsFacade {
  /** botId -> 過去 1 時間の送信タイムスタンプ */
  const rateHistory = new Map<string, number[]>();
  /** post の分。同じ形 */
  const postHistory = new Map<string, number[]>();
  /** お知らせの分。発言を止めないよう、別に数える */
  const noticeHistory = new Map<string, number[]>();

  const rt = () => {
    const r = getRuntime();
    if (!r) throw invalid("サーバーが起動完了する前に Bot API は呼べません");
    return r;
  };

  const checkDedupe = async (r: RuntimeServices, botId: string, dedupeKey: string | undefined): Promise<boolean> => {
    if (!dedupeKey || !r.dedupe) return true;
    const now = r.clock.now();
    const expires = new Date(now.getTime() + DEDUPE_TTL_MS);
    return r.dedupe.claim(pluginId, botId, dedupeKey, expires.toISOString(), now.toISOString());
  };

  /** 届けられなかったときは、同じキーで送り直せるよう記録を取り消す */
  const releasing = async <T>(r: RuntimeServices, botId: string, dedupeKey: string | undefined, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (dedupeKey) await r.dedupe?.release(pluginId, botId, dedupeKey).catch(() => {});
      throw e;
    }
  };

  const allowed = (botId: string) => !!allowedBots?.has(botId);
  const toCard = async (card: PluginCard, files: Uint8Array[]): Promise<MessageCard> => {
    requireCap(pluginId, granted, "ui");
    try {
      return sanitizeCard({ ...card, blocks: await expand(card?.blocks) }, files);
    } catch (e) {
      throw e instanceof KarakuriError ? e : invalid(e instanceof Error ? e.message : String(e));
    }
  };
  const postText = (raw: string): string => {
    const text = raw.trim();
    if (!text || text.length > MAX_POST_CHARS) throw invalid(`text は 1〜${MAX_POST_CHARS} 字で指定してください`);
    return text;
  };

  return {
    async update(input: PluginPostUpdate): Promise<boolean> {
      requireCap(pluginId, granted, "bots:post");
      if (!allowed(input.botId)) return false;
      const files: Uint8Array[] = [];
      const patch = {
        ...(input.text !== undefined ? { text: postText(input.text) } : {}),
        ...(input.card !== undefined ? { card: input.card && (await toCard(input.card, files)) } : {}),
        ...(input.notice ? { notice: true as const } : {}),
      };
      return rt().bots.updatePosted(input.botId, pluginId, input.messageId, patch, files);
    },

    async remove(botId: string, messageId: string): Promise<boolean> {
      requireCap(pluginId, granted, "bots:post");
      return allowed(botId) && rt().bots.removePosted(botId, pluginId, messageId);
    },

    async react(botId: string, messageId: string, reactions: string[]): Promise<boolean> {
      requireCap(pluginId, granted, "bots:post");
      if (!Array.isArray(reactions)) throw invalid("reactions は絵文字の配列で指定してください");
      return allowed(botId) && rt().bots.setReactions(botId, messageId, reactions);
    },

    async posted(botId: string, before?: string) {
      requireCap(pluginId, granted, "bots:post");
      if (!allowed(botId)) return { messages: [] };
      const r = await rt().bots.listPosted(botId, pluginId, { limit: HISTORY_PAGE, ...(before ? { before } : {}) });
      return {
        messages: r.messages.map((m) => ({ id: m.id, text: m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(""), at: m.createdAt, ...(m.meta.card ? { card: m.meta.card } : {}) })).reverse(),
        ...(r.next ? { next: r.next } : {}),
      };
    },

    async history(botId: string, query: PluginHistoryQuery = {}): Promise<PluginHistoryResult> {
      requireCap(pluginId, granted, "bots:read");
      if (!allowedBots || !allowedBots.has(botId)) throw invalid(`プラグイン '${pluginId}' には Bot '${botId}' の会話を読む許可がありません（allowedBots）`);
      const limit = query.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid("limit は 1〜100 の整数で指定してください");
      const r = rt();
      const out: PluginMessage[] = [];
      let before = query.before;
      let hasMore = true;
      for (let i = 0; i < HISTORY_MAX_PAGES && out.length < limit && hasMore; i++) {
        const page = await r.bots.listMessages(botId, { limit: HISTORY_PAGE, ...(before ? { before } : {}) });
        hasMore = page.hasMore;
        if (!page.messages.length) break;
        before = page.messages[0]!.id;
        // 新しい方から詰め、返すときは古い順にする
        for (const m of [...page.messages].reverse()) {
          const pm = toPluginMessage(m);
          if (!pm) continue;
          if (out.length >= limit) {
            hasMore = true;
            break;
          }
          out.unshift(pm);
        }
      }
      return { messages: out, hasMore };
    },

    async list(): Promise<PluginBotSummary[]> {
      requireAnyCap(pluginId, granted, ["bots:event", "bots:channel", "bots:read", "bots:post", "events:read"]);
      const bots = await rt().bots.listBots();
      return bots.map((b) => ({ id: b.id, name: b.name, ...(b.groupId ? { groupId: b.groupId } : {}), allowed: !!allowedBots?.has(b.id) }));
    },

    async deliverEvent(input: PluginEventInput): Promise<PluginEventResult> {
      requireCap(pluginId, granted, "bots:event");
      const r = rt();
      const nowMs = r.clock.now().getTime();
      const recent = (rateHistory.get(input.botId) ?? []).filter((t) => nowMs - t < EVENT_RATE_WINDOW_MS);
      if (recent.length >= MAX_EVENTS_PER_HOUR) {
        rateHistory.set(input.botId, recent);
        return { accepted: false, reason: "rate_limited" };
      }
      if (!(await checkDedupe(r, input.botId, input.dedupeKey))) {
        return { accepted: false, reason: "duplicate" };
      }
      recent.push(nowMs);
      rateHistory.set(input.botId, recent);

      const wrapped = externalText(input.payload);
      const text = input.instruction ? `${input.instruction}\n\n${wrapped}` : wrapped;
      const inboxId = await releasing(r, input.botId, input.dedupeKey, () =>
        r.bots.deliverPluginEvent(
          input.botId,
          {
            type: "event",
            pluginId,
            name: input.sourceName,
            // 指示はプラグインが渡したもの。ユーザーが書いたとは確かめられないので、承認の判断ではユーザーの指示として扱わない
            ...(input.instruction ? { instruction: input.instruction, instructionBy: "plugin" as const } : {}),
          },
          text,
        ),
      );
      return { accepted: true, inboxId };
    },

    async post(input: PluginPostInput): Promise<PluginPostResult> {
      requireCap(pluginId, granted, "bots:post");
      if (!allowedBots || !allowedBots.has(input.botId)) return { accepted: false, reason: "not_allowed" };
      const text = postText(input.text);
      if (input.notice && input.card?.waiting) throw invalid("notice の card に waiting は付けられません");
      const history = input.notice ? noticeHistory : postHistory;
      const files: Uint8Array[] = [];
      const card = input.card ? await toCard(input.card, files) : undefined;
      const r = rt();
      const nowMs = r.clock.now().getTime();
      const recent = (history.get(input.botId) ?? []).filter((t) => nowMs - t < EVENT_RATE_WINDOW_MS);
      history.set(input.botId, recent);
      if (recent.length >= MAX_POSTS_PER_HOUR) return { accepted: false, reason: "rate_limited" };
      if (!(await checkDedupe(r, input.botId, input.dedupeKey))) return { accepted: false, reason: "duplicate" };
      recent.push(nowMs);
      const messageId = await releasing(r, input.botId, input.dedupeKey, () => r.bots.postMessage(input.botId, { type: "event", pluginId, name: input.sourceName }, text, card, input.notice, files, input.now));
      return { accepted: true, messageId };
    },

    async sendChannelMessage(input: ChannelMessageInput): Promise<ChannelMessageResult> {
      requireCap(pluginId, granted, "bots:channel");
      if (!allowedBots || !allowedBots.has(input.botId)) {
        return { accepted: false, reason: "not_allowed" };
      }
      const r = rt();
      if (!(await checkDedupe(r, input.botId, input.dedupeKey))) {
        return { accepted: false, reason: "duplicate" };
      }
      const res = await releasing(r, input.botId, input.dedupeKey, () =>
        r.bots.sendChannelMessage(
          input.botId,
          {
            type: "channel",
            pluginId,
            channelId: input.channelId,
            senderId: input.senderId,
            ...(input.senderName ? { senderName: input.senderName } : {}),
            name: input.channelName,
          },
          { text: input.text, ...(input.images?.length ? { images: input.images } : {}) },
        ),
      );
      return {
        accepted: true,
        inboxId: res.inboxId,
        status: res.status === "started" ? "started" : "queued",
        ...(res.runId ? { runId: res.runId } : {}),
      };
    },
  };
}

/** プラグインに見せる形にする。道具の結果・画面にだけ出すもの・中身のないものは返さない */
function toPluginMessage(m: ChatMessage): PluginMessage | undefined {
  if (m.role === "tool" || isDisplayOnly(m) || m.meta.silent) return undefined;
  const text = m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
  const tools = m.parts.flatMap((p) => (p.type === "toolCall" ? [p.name] : []));
  const hasImages = m.parts.some((p) => p.type === "image");
  if (!text.trim() && !tools.length && !hasImages) return undefined;
  const a = m.author;
  const author: PluginMessage["author"] =
    m.role === "assistant" && !isPosted(m)
      ? { type: "assistant" }
      : !a || a.type === "user"
        ? { type: "user" }
        : a.type === "agent"
          ? { type: "bot", id: a.agentId, name: a.name, reply: a.reply }
          : a.type === "channel"
            ? { type: "channel", name: a.name, ...(a.senderName ? { senderName: a.senderName } : {}), external: true }
            : { type: "event", name: a.name, ...(a.pluginId ? { pluginId: a.pluginId } : {}), ...(a.scheduleId ? { scheduleId: a.scheduleId } : {}), external: isOutsider(a) };
  return {
    id: m.id,
    author,
    text,
    at: m.receivedAt ?? m.createdAt,
    ...(hasImages ? { hasImages: true } : {}),
    ...(tools.length ? { tools } : {}),
  };
}

export function createPluginModelsFacade(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  getRuntime: () => RuntimeServices | undefined,
  aborts: Set<AbortController>,
): PluginModelsFacade {
  const lock = new KeyedLock();
  const models = () => {
    const m = getRuntime()?.models;
    if (!m) throw invalid("サーバーが起動完了する前にモデルは使えません");
    return m;
  };
  return {
    async list(): Promise<PluginModelSummary[]> {
      requireCap(pluginId, granted, "models");
      return (await models().list()).map((m) => ({ id: m.id, name: m.name ?? m.modelId, providerId: m.providerId, contextWindow: m.contextWindow, maxTokens: m.maxTokens, input: [...m.input] }));
    },

    async generate(input) {
      requireCap(pluginId, granted, "models");
      const m = models();
      if (!input.modelId) throw invalid("modelId を指定してください");
      if (!input.text?.trim()) throw invalid("text を指定してください");
      const maxTokens = input.maxTokens ?? GENERATE_DEFAULT_TOKENS;
      if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > GENERATE_MAX_TOKENS) throw invalid(`maxTokens は 1〜${GENERATE_MAX_TOKENS} の整数で指定してください`);
      // プラグインを止めたら、待っている分も含めて止める
      const ac = new AbortController();
      aborts.add(ac);
      const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(GENERATE_TIMEOUT_MS), ...(input.signal ? [input.signal] : [])]);
      try {
        return await lock.run("generate", () =>
          m.generate({ modelId: input.modelId, purpose: `plugin-${pluginId}`, sessionId: `plugin:${pluginId}`, system: input.system ?? "", text: input.text, maxTokens, signal }),
        );
      } finally {
        aborts.delete(ac);
      }
    },
  };
}

export function createPluginToolsFacade(pluginId: string, granted: ReadonlySet<PluginCapability>, getRuntime: () => RuntimeServices | undefined): PluginToolsFacade {
  const tools = () => {
    requireCap(pluginId, granted, "tools:call");
    const t = getRuntime()?.pluginTools;
    if (!t) throw invalid("サーバーが起動完了する前に道具は使えません");
    return t;
  };
  return {
    list: async () => tools().list(),
    call: async (input) => {
      if (!input?.tool) throw invalid("tool を指定してください");
      return tools().call(pluginId, input);
    },
    result: async (callId, o = {}) => tools().result(pluginId, callId, o.waitMs),
  };
}

export function createPluginEventsFacade(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  getRuntime: () => RuntimeServices | undefined,
  logger: Logger,
  aborts: Set<AbortController>,
): PluginEventsFacade {
  return {
    seen(id: string) {
      requireCap(pluginId, granted, "events:read");
      return getRuntime()?.notifications?.wasSeen(id) ?? false;
    },
    subscribe(handler: (event: ServerEvent) => void | Promise<void>) {
      requireCap(pluginId, granted, "events:read");
      const r = getRuntime();
      if (!r) throw invalid("サーバーが起動完了する前にイベントは購読できません");
      const ac = new AbortController();
      aborts.add(ac);
      const stream = r.hub.subscribe(ac.signal);
      void (async () => {
        try {
          for await (const e of stream) {
            if (ac.signal.aborted) break;
            try {
              await handler(e);
            } catch (err) {
              logger.warn("event handler failed", { eventType: e.event.type, error: String(err) });
            }
          }
        } catch (err) {
          if (!ac.signal.aborted) logger.warn("event subscription failed", { error: String(err) });
        } finally {
          aborts.delete(ac);
        }
      })();
      return () => {
        ac.abort();
        aborts.delete(ac);
      };
    },
  };
}
