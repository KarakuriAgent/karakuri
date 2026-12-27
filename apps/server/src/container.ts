// Composition root: ここだけが具体的な実装を知っている
import { createHmac } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentSpecBuilder,
  ApprovalJudge,
  AppViewService,
  ApprovalService,
  Interactions,
  NotificationService,
  PluginToolService,
  rememberedAction,
  type PushSender,
  QuestionService,
  RemoteTaskService,
  ScheduleService,
  SkillService,
  SubscriptionService,
  BotService,
  ChatService,
  modelCaller,
  runOrigin,
  ConfigService,
  consoleLogger,
  EventHub,
  LocalProviderSeeder,
  MemoryService,
  randomIds,
  RunExecutor,
  RunRegistry,
  systemClock,
  ConversationSearch,
  type AgentEngine,
  type Clock,
  type HookProvider,
  type Logger,
  type ModelCatalog,
  type PromptContributor,
  type SpeechBackend,
  type Stores,
  ToolGate,
  ToolService,
  type ToolDriver,
  type VoiceProviderAdapter,
  type TurnRecall,
  VoiceSessionService,
} from "@karakuri/core";
import { PiAgentEngine, PiModelCatalog } from "@karakuri/engine-pi";
import { longTermMemory, type LongTermMemory } from "@karakuri/memory-longterm";
import type { PluginManager } from "@karakuri/plugins";
import { webPush } from "@karakuri/push-web";
import { fcmPush } from "@karakuri/push-fcm";
import { FsSkillStore } from "@karakuri/skills-fs";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { basicTools, choiceTools, conversationTools, reactionTools, scheduleTools } from "@karakuri/tools-basic";
import { commandTools, ShareService, shareTools } from "@karakuri/tools-command";
import { imageTools } from "@karakuri/tools-image";
import { mcpCommandTools, mcpHttpTools } from "@karakuri/tools-mcp";
import { webTools } from "@karakuri/tools-web";
import { createChibiVoiceAdapter } from "@karakuri/voice-chibi";
import { createSpeechCppVoiceAdapter } from "@karakuri/voice-speechcpp";
import { OidcAuth } from "./auth/oidc.js";
import { MemoryAuthSessionStore, SqliteAuthSessionStore, type AuthSessionStore } from "./auth/sessions.js";
import { MemoryApiTokenStore, SqliteApiTokenStore, type ApiTokenStore } from "./auth/tokens.js";
import { FocusVoiceService, launchdRestart } from "./focus-voices.js";
import { focusVoicesDir, pluginDataDir, pluginsConfigPath, pluginsDir, skillsDir, voiceModelsDir, type ServerConfig } from "./config.js";

export interface Container {
  logger: Logger;
  stores: Stores;
  engine: AgentEngine;
  catalog: ModelCatalog;
  config: ConfigService;
  chat: ChatService;
  bots: BotService;
  memory: MemoryService;
  /** 会話の検索（左メニューと、道具「会話の検索」） */
  search: ConversationSearch;
  /** 長期記憶（過去の会話の索引と、それを探す道具） */
  longTerm: LongTermMemory;
  tools: ToolService;
  /** Bot どうしのファイルの共有 */
  shares: ShareService;
  skills: SkillService;
  apps: AppViewService;
  approvals: ApprovalService;
  questions: QuestionService;
  subscriptions: SubscriptionService;
  schedules: ScheduleService;
  remoteTasks: RemoteTaskService;
  notifications: NotificationService;
  plugins?: PluginManager;
  hub: EventHub;
  seeder: LocalProviderSeeder;
  voice: VoiceSessionService;
  focusVoices: FocusVoiceService;
  auth: OidcAuth;
}

export interface ContainerOverrides {
  stores?: Stores;
  engine?: AgentEngine;
  catalog?: ModelCatalog;
  logger?: Logger;
  /** 予定の時刻の判断に使う */
  clock?: Clock;
  authSessions?: AuthSessionStore;
  apiTokens?: ApiTokenStore;
  speech?: SpeechBackend;
  voiceAdapters?: VoiceProviderAdapter[];
  /** speech.cpp の再起動。省略時は cfg.speechLaunchdLabel の launchd のジョブ */
  restartSpeech?: () => Promise<void>;
  /** 道具の種類。省略時は組み込みのもの */
  toolDrivers?: ToolDriver[];
  /** Bot の作業フォルダと共有フォルダを作る場所。省略時は ~/karakuri-work */
  workRoot?: string;
  /** 通知の届け方。省略時は Web Push */
  pushSenders?: PushSender[];
  /** 通知を送るまでに待つ時間 */
  notifyDelayMs?: number;
  /** 外部プラグイン管理 */
  plugins?: PluginManager;
  /** 発言に過去の記録を添える口。省略時は長期記憶 */
  turnRecall?: TurnRecall;
  // 将来の拡張はここに差し込む
  promptContributors?: PromptContributor[];
  hookProviders?: HookProvider[];
}

/** 長期記憶の索引。本体の DB とは分ける（索引なので、消しても会話から作り直せる） */
export const memoryDbPath = (cfg: ServerConfig) => (cfg.dbPath === ":memory:" ? ":memory:" : resolve(cfg.dataDir, "memory.db"));

/** コマンドから常に隠す場所。ソースも、書き換えられると次の起動で囲いの外のコードとして動くため */
export function protectedPaths(cfg: ServerConfig, extra: string[] = []): string[] {
  const db = cfg.dbPath === ":memory:" ? [] : [cfg.dbPath, memoryDbPath(cfg)].flatMap((f) => ["", "-wal", "-shm", "-journal"].map((x) => resolve(f + x)));
  // スキルを選んだ Bot では、dataDir は skills を除く中身に分かれる。鍵・mcp.json・プラグイン関連は、まだなくても必ず入れる
  return [
    ...new Set([
      resolve(cfg.dataDir),
      resolve(cfg.dataDir, "master.key"),
      resolve(cfg.dataDir, "mcp.json"),
      resolve(pluginsDir(cfg.dataDir)),
      resolve(pluginsConfigPath(cfg.dataDir)),
      resolve(pluginDataDir(cfg.dataDir)),
      resolve(voiceModelsDir(cfg.dataDir)),
      resolve(focusVoicesDir(cfg.dataDir)),
      ...db,
      fileURLToPath(new URL("../../..", import.meta.url)).replace(/\/$/, ""),
      ...extra.map((p) => resolve(p)),
    ]),
  ];
}

export function createContainer(cfg: ServerConfig, o: ContainerOverrides = {}): Container {
  const logger = o.logger ?? consoleLogger(cfg.logLevel);
  const db = o.stores && o.authSessions ? undefined : openDatabase(cfg.dbPath);
  const stores = o.stores ?? createSqliteStores(db!, cfg.secretKey);
  const authSessions = o.authSessions ?? (db ? new SqliteAuthSessionStore(db) : new MemoryAuthSessionStore());
  const apiTokens = o.apiTokens ?? (db ? new SqliteApiTokenStore(db) : new MemoryApiTokenStore());
  const engine = o.engine ?? new PiAgentEngine({ ids: randomIds });
  const catalog = o.catalog ?? new PiModelCatalog();

  const skillRoot = resolve(skillsDir(cfg.dataDir));
  const skills = new SkillService({ store: new FsSkillStore(skillRoot), stores, logger });
  const pluginDrivers = o.plugins?.toolDrivers() ?? [];
  // hub と bots は、この後で作る
  const longTerm = longTermMemory({
    stores,
    dbPath: memoryDbPath(cfg),
    logger,
    clock: systemClock,
    origin: (id) => bots.origin(id),
    subscribe: (signal) => hub.subscribe(signal),
    callModel: modelCaller({ stores, engine, ids: randomIds }),
  });
  const search = new ConversationSearch({ stores });
  // tools は、この後で作る
  const denied = () => protectedPaths(cfg, o.plugins?.protectedPaths() ?? []);
  const shares = new ShareService({ stores, workDir: (id) => tools.workDir(id), ids: randomIds, clock: systemClock, denied, ...(o.workRoot ? { workRoot: o.workRoot } : {}) });
  const baseDrivers = o.toolDrivers ?? [
    basicTools({ timezone: async () => (await stores.settings.get()).timezone }),
    scheduleTools({ service: () => schedules }),
    choiceTools({ claim: (id) => bots.claimChoices(id) }),
    reactionTools({ react: (id, r) => bots.react(id, r) }),
    conversationTools({ search, origin: (id) => bots.origin(id), timezone: async () => (await stores.settings.get()).timezone }),
    webTools(),
    imageTools(),
    mcpHttpTools(),
    mcpCommandTools({ file: resolve(cfg.dataDir, "mcp.json") }),
    commandTools({ protectedPaths: denied, skillsDir: skillRoot, sharedRoot: shares.root, ...(o.workRoot ? { workRoot: o.workRoot } : {}) }),
    shareTools(shares),
    longTerm.driver,
  ];
  const tools = new ToolService({
    stores,
    skills,
    shares,
    drivers: [...baseDrivers, ...pluginDrivers],
    clock: systemClock,
    logger,
    // subscriptions・remoteTasks・schedules は、この後で作る
    tasks: {
      add: (...a) => remoteTasks.add(...a),
      check: (...a) => remoteTasks.check(...a),
      jobs: (...a) => remoteTasks.jobs(...a),
      get: (...a) => remoteTasks.get(...a),
      cancel: (...a) => remoteTasks.cancel(...a),
    },
    changed: {
      provider: async (id) => void (await Promise.all([subscriptions.providerChanged(id), remoteTasks.providerChanged(id)])),
      agent: async (id) => void (await Promise.all([subscriptions.agentChanged(id), remoteTasks.agentChanged(id), schedules.agentChanged(id)])),
      tools: (id) => subscriptions.toolsChanged(id),
    },
    // bots は、この後で作る。話題ごとのチャットは、本人の発言でしか動かない
    origin: async (agentId, sessionId) => {
      const root = await bots.origin(agentId);
      if (root) return runOrigin(root);
      return (await stores.sessions.get(sessionId))?.kind === "chat" ? "user" : undefined;
    },
  });
  const config = new ConfigService(stores, catalog, process.env, tools);
  const hub = new EventHub();
  const runs = new RunRegistry(hub);
  const common = { stores, runs, ids: randomIds, clock: systemClock, logger };
  const approvals = new ApprovalService({
    ...common,
    hub,
    remember: async (a, x) => (a.source ? o.plugins?.rememberTool(a.source.pluginId, a.tool, rememberedAction(x.change)) : tools.remember(a.agentId, a.origin!, x.change)),
    // chat と bots は、この後で作る
    ask: async (a, text) => ((await stores.sessions.get(a.sessionId))?.kind === "bot" ? bots.ask(a.agentId, { text }) : chat.ask(a.sessionId, { text })),
  });
  const questions = new QuestionService({ ...common, hub });
  const basePushSenders = o.pushSenders ?? [webPush({ secrets: stores.secrets }), ...(cfg.fcmServiceAccount ? [fcmPush({ serviceAccount: cfg.fcmServiceAccount })] : [])];
  const notifications = new NotificationService({
    stores,
    hub,
    questions,
    senders: () => [...basePushSenders, ...(o.plugins?.pushSenders() ?? [])],
    clock: systemClock,
    logger,
    delayMs: o.notifyDelayMs,
  });
  const interactions = new Interactions({ stores, engine, ids: randomIds, questions });
  const judge = new ApprovalJudge({ stores, engine, ids: randomIds, logger });
  const gate = new ToolGate({ stores, approvals, judge, tools, logger });
  const pluginTools = new PluginToolService({ ...common, tools, approvals, judge, hub, access: (id) => o.plugins?.toolAccess(id), chatOf: (id) => bots.getChat(id) });
  pluginTools.start();
  const apps = new AppViewService({ stores, tools, gate, logger });
  const basePrompts = o.promptContributors ?? [];
  const baseHooks = o.hookProviders ?? [];
  const specBuilder = new AgentSpecBuilder({
    stores,
    ids: randomIds,
    clock: systemClock,
    logger,
    tools,
    skills,
    gate,
    interactions,
    promptContributors: () => [...basePrompts, ...(o.plugins?.promptContributors() ?? [])],
    hookProviders: () => [...baseHooks, ...(o.plugins?.hookProviders() ?? [])],
  });
  const executor = new RunExecutor({
    ...common,
    engine,
    specBuilder,
    recall: o.turnRecall ?? longTerm.turn,
    // voice はこの後で作る（遅延評価）
    voiceGuideKind: () => voice.voiceGuideKind(),
  });
  const memory = new MemoryService({ ...common, engine, hub });
  const chat = new ChatService({ ...common, executor, hub });
  const bots = new BotService({ ...common, engine, executor, memory, hub, tools, notifications });
  const subscriptions = new SubscriptionService({ stores, tools, deliver: (id, author, uri) => bots.deliver(id, author, uri), ids: randomIds, clock: systemClock, logger });
  const remoteTasks = new RemoteTaskService({ stores, tools, interactions, deliver: (id, author, text) => bots.deliverResult(id, author, text), ids: randomIds, clock: systemClock, logger });
  const schedules = new ScheduleService({
    stores,
    scripts: {
      problem: async (id) => {
        const t = await tools.scriptTool(id);
        return typeof t === "string" ? t : undefined;
      },
      run: async (id, s, signal) => {
        const t = await tools.scriptTool(id);
        if (typeof t === "string") throw new Error(t);
        if (await gate.denied(id, t.providerId, t.tool, { command: s.command, ...(s.cwd ? { cwd: s.cwd } : {}) })) throw new Error("このコマンドは設定で禁止されています");
        return tools.runScript(id, t.providerId, s, signal);
      },
    },
    deliver: (...a) => bots.deliverSchedule(...a),
    unattended: (id) => bots.unattended(id),
    runningSchedule: (id) => bots.runningSchedule(id),
    ids: randomIds,
    clock: o.clock ?? systemClock,
    logger,
  });
  const seeder = new LocalProviderSeeder(stores, config, logger);
  const defaultVoiceAdapters: VoiceProviderAdapter[] = [
    ...(o.speech ? [] : [createSpeechCppVoiceAdapter()]),
    createChibiVoiceAdapter({ modelsDir: join(voiceModelsDir(cfg.dataDir), "chibi"), logger }),
  ];
  const voice = new VoiceSessionService({
    stores,
    ...(o.speech ? { speech: o.speech } : {}),
    voiceAdapters: o.voiceAdapters ?? defaultVoiceAdapters,
    bots,
    chat,
    approvals,
    questions,
    hub,
    ids: randomIds,
    clock: o.clock ?? systemClock,
    logger,
    setLongTermIngestPaused: (paused) => longTerm.setIngestPaused?.(paused),
  });

  const restartSpeech = o.restartSpeech ?? (cfg.speechLaunchdLabel ? launchdRestart(cfg.speechLaunchdLabel) : undefined);
  const focusVoices = new FocusVoiceService({ dir: focusVoicesDir(cfg.dataDir), voice, stores, ...(restartSpeech ? { restart: restartSpeech } : {}) });

  const auth = new OidcAuth(
    {
      ...cfg.oidc,
      publicUrls: cfg.publicUrls,
      // ログイン中の一時クッキーの署名鍵は master key から導出
      cookieSecret: createHmac("sha256", cfg.secretKey).update("karakuri:login-cookie").digest("base64url"),
    },
    authSessions,
    logger,
    apiTokens,
  );

  o.plugins?.attachRuntime(
    {
      bots,
      hub,
      models: { list: () => stores.models.list(), generate: modelCaller({ stores, engine, ids: randomIds }) },
      dedupe: stores.pluginDedupe,
      notifications,
      clock: o.clock ?? systemClock,
      tools,
      pluginTools,
    },
    stores,
  );

  return { logger, stores, engine, catalog, config, chat, bots, memory, search, longTerm, tools, shares, skills, apps, approvals, questions, subscriptions, schedules, remoteTasks, notifications, ...(o.plugins ? { plugins: o.plugins } : {}), hub, seeder, voice, focusVoices, auth };
}
