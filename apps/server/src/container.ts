// Composition root: ここだけが具体的な実装を知っている
import { createHmac } from "node:crypto";
import {
  AgentSpecBuilder,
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
  ToolService,
  type ToolDriver,
} from "@karakuri/core";
import { PiAgentEngine, PiModelCatalog } from "@karakuri/engine-pi";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { basicTools } from "@karakuri/tools-basic";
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

export function createContainer(cfg: ServerConfig, o: ContainerOverrides = {}): Container {
  const logger = o.logger ?? consoleLogger(cfg.logLevel);
  const db = o.stores && o.authSessions ? undefined : openDatabase(cfg.dbPath);
  const stores = o.stores ?? createSqliteStores(db!, cfg.secretKey);
  const authSessions = o.authSessions ?? (db ? new SqliteAuthSessionStore(db) : new MemoryAuthSessionStore());
  const engine = o.engine ?? new PiAgentEngine({ ids: randomIds });
  const catalog = o.catalog ?? new PiModelCatalog();

  const config = new ConfigService(stores, catalog);
  const tools = new ToolService({
    stores,
    drivers: o.toolDrivers ?? [basicTools({ timezone: async () => (await stores.settings.get()).timezone })],
    clock: systemClock,
    logger,
  });
  const specBuilder = new AgentSpecBuilder({
    stores,
    ids: randomIds,
    clock: systemClock,
    logger,
    tools,
    promptContributors: o.promptContributors ?? [],
    hookProviders: o.hookProviders ?? [],
  });
  const hub = new EventHub();
  const runs = new RunRegistry(hub);
  const common = { stores, runs, ids: randomIds, clock: systemClock, logger };
  const executor = new RunExecutor({ ...common, engine, specBuilder });
  const memory = new MemoryService({ ...common, engine, hub });
  const chat = new ChatService({ ...common, executor });
  const bots = new BotService({ ...common, engine, executor, memory, hub });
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

  return { logger, stores, engine, catalog, config, chat, bots, memory, tools, hub, seeder, auth };
}
