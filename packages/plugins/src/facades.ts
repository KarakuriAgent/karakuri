import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  externalText,
  invalid,
  type BotService,
  type Clock,
  type EventHub,
  type Logger,
  type PluginDedupeRepo,
  type PluginKvRepo,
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
  PluginEventsFacade,
  PluginKv,
  PluginSecrets,
  PluginStorage,
} from "@karakuri/plugin-sdk";
import { resolveInsideDir } from "./manifest.js";

const MAX_KV_VALUE_BYTES = 1024 * 1024;
const DEDUPE_TTL_MS = 24 * 60 * 60_000;
const EVENT_RATE_WINDOW_MS = 60 * 60_000;
const MAX_EVENTS_PER_HOUR = 20;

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
  bots: Pick<BotService, "listBots" | "deliverPluginEvent" | "sendChannelMessage">;
  hub: EventHub;
  dedupe?: PluginDedupeRepo;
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
): PluginBotsFacade {
  /** botId -> 過去 1 時間の送信タイムスタンプ */
  const rateHistory = new Map<string, number[]>();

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

  return {
    async list(): Promise<PluginBotSummary[]> {
      requireAnyCap(pluginId, granted, ["bots:event", "bots:channel", "events:read"]);
      const bots = await rt().bots.listBots();
      return bots.map((b) => ({ id: b.id, name: b.name, ...(b.groupId ? { groupId: b.groupId } : {}) }));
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

export function createPluginEventsFacade(
  pluginId: string,
  granted: ReadonlySet<PluginCapability>,
  getRuntime: () => RuntimeServices | undefined,
  logger: Logger,
  aborts: Set<AbortController>,
): PluginEventsFacade {
  return {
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
