// Composition root: ここだけが具体的な実装を知っている
import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentSpecBuilder,
  ApprovalJudge,
  ApprovalService,
  BotService,
  ChatService,
  ConfigService,
  consoleLogger,
  EventHub,
  LocalProviderSeeder,
  MemoryService,
  randomIds,
  RunExecutor,
  RunRegistry,
  systemClock,
  type AgentEngine,
  type HookProvider,
  type Logger,
  type ModelCatalog,
  type PromptContributor,
  type Stores,
  ToolGate,
  ToolService,
  type ToolDriver,
} from "@karakuri/core";
import { PiAgentEngine, PiModelCatalog } from "@karakuri/engine-pi";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { basicTools } from "@karakuri/tools-basic";
import { commandPrompt, commandTools } from "@karakuri/tools-command";
import { webTools } from "@karakuri/tools-web";
import { OidcAuth } from "./auth/oidc.js";
import { MemoryAuthSessionStore, SqliteAuthSessionStore, type AuthSessionStore } from "./auth/sessions.js";
import type { ServerConfig } from "./config.js";

export interface Container {
  logger: Logger;
  stores: Stores;
  engine: AgentEngine;
  catalog: ModelCatalog;
  config: ConfigService;
  chat: ChatService;
  bots: BotService;
  memory: MemoryService;
  tools: ToolService;
  approvals: ApprovalService;
  hub: EventHub;
  seeder: LocalProviderSeeder;
  auth: OidcAuth;
}

export interface ContainerOverrides {
  stores?: Stores;
  engine?: AgentEngine;
  catalog?: ModelCatalog;
  logger?: Logger;
  authSessions?: AuthSessionStore;
  /** 道具の種類。省略時は組み込みのもの */
  toolDrivers?: ToolDriver[];
  // 将来の拡張（skills / 権限）はここに差し込む
  promptContributors?: PromptContributor[];
  hookProviders?: HookProvider[];
}

/** コマンドから常に隠す場所。ソースも、書き換えられると次の起動で囲いの外のコードとして動くため */
function protectedPaths(cfg: ServerConfig): string[] {
  const db = cfg.dbPath === ":memory:" ? [] : ["", "-wal", "-shm", "-journal"].map((x) => resolve(cfg.dbPath + x));
  return [resolve(cfg.dataDir), ...db, fileURLToPath(new URL("../../..", import.meta.url)).replace(/\/$/, "")];
}

export function createContainer(cfg: ServerConfig, o: ContainerOverrides = {}): Container {
  const logger = o.logger ?? consoleLogger(cfg.logLevel);
  const db = o.stores && o.authSessions ? undefined : openDatabase(cfg.dbPath);
  const stores = o.stores ?? createSqliteStores(db!, cfg.secretKey);
  const authSessions = o.authSessions ?? (db ? new SqliteAuthSessionStore(db) : new MemoryAuthSessionStore());
  const engine = o.engine ?? new PiAgentEngine({ ids: randomIds });
  const catalog = o.catalog ?? new PiModelCatalog();

  const tools = new ToolService({
    stores,
    drivers: o.toolDrivers ?? [basicTools({ timezone: async () => (await stores.settings.get()).timezone }), webTools(), commandTools({ protectedPaths: protectedPaths(cfg) })],
    clock: systemClock,
    logger,
  });
  const config = new ConfigService(stores, catalog, process.env, tools);
  const hub = new EventHub();
  const runs = new RunRegistry(hub);
  const common = { stores, runs, ids: randomIds, clock: systemClock, logger };
  const approvals = new ApprovalService({
    ...common,
    remember: (a, o) => tools.remember(a.agentId, a.origin!, o.change),
    // chat と bots は、この後で作る
    ask: async (a, text) => ((await stores.sessions.get(a.sessionId))?.kind === "bot" ? (await bots.send(a.agentId, { text })).inboxId : chat.ask(a.sessionId, { text })),
  });
  const gate = new ToolGate({ stores, approvals, judge: new ApprovalJudge({ stores, engine, ids: randomIds, logger }), tools, logger });
  const specBuilder = new AgentSpecBuilder({
    stores,
    ids: randomIds,
    clock: systemClock,
    logger,
    tools,
    gate,
    promptContributors: o.promptContributors ?? [commandPrompt(stores)],
    hookProviders: o.hookProviders ?? [],
  });
  const executor = new RunExecutor({ ...common, engine, specBuilder });
  const memory = new MemoryService({ ...common, engine, hub });
  const chat = new ChatService({ ...common, executor });
  const bots = new BotService({ ...common, engine, executor, memory, hub, tools });
  const seeder = new LocalProviderSeeder(stores, config, logger);

  const auth = new OidcAuth(
    {
      ...cfg.oidc,
      publicUrls: cfg.publicUrls,
      // ログイン中の一時クッキーの署名鍵は master key から導出
      cookieSecret: createHmac("sha256", cfg.secretKey).update("karakuri:login-cookie").digest("base64url"),
    },
    authSessions,
    logger,
  );

  return { logger, stores, engine, catalog, config, chat, bots, memory, tools, approvals, hub, seeder, auth };
}
