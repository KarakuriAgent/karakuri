// Composition root: ここだけが具体的な実装を知っている
import {
  AgentSpecBuilder,
  ChatService,
  ConfigService,
  consoleLogger,
  LocalProviderSeeder,
  randomIds,
  RunRegistry,
  systemClock,
  type AgentEngine,
  type HookProvider,
  type Logger,
  type ModelCatalog,
  type PromptContributor,
  type Stores,
  type ToolProvider,
} from "@karakuri/core";
import { PiAgentEngine, PiModelCatalog } from "@karakuri/engine-pi";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { BearerTokenAuthenticator, CloudflareAccessAuthenticator, type Authenticator } from "./auth.js";
import type { ServerConfig } from "./config.js";

export interface Container {
  logger: Logger;
  stores: Stores;
  engine: AgentEngine;
  catalog: ModelCatalog;
  config: ConfigService;
  chat: ChatService;
  seeder: LocalProviderSeeder;
  authenticators: Authenticator[];
}

export interface ContainerOverrides {
  stores?: Stores;
  engine?: AgentEngine;
  catalog?: ModelCatalog;
  logger?: Logger;
  // 将来の拡張（MCP / skills / 権限）はここに差し込む
  toolProviders?: ToolProvider[];
  promptContributors?: PromptContributor[];
  hookProviders?: HookProvider[];
}

export function createContainer(cfg: ServerConfig, o: ContainerOverrides = {}): Container {
  const logger = o.logger ?? consoleLogger(cfg.logLevel);
  const stores = o.stores ?? createSqliteStores(openDatabase(cfg.dbPath), cfg.secretKey);
  const engine = o.engine ?? new PiAgentEngine({ ids: randomIds });
  const catalog = o.catalog ?? new PiModelCatalog();

  const config = new ConfigService(stores, catalog);
  const specBuilder = new AgentSpecBuilder({
    stores,
    toolProviders: o.toolProviders ?? [],
    promptContributors: o.promptContributors ?? [],
    hookProviders: o.hookProviders ?? [],
  });
  const chat = new ChatService({ stores, engine, specBuilder, runs: new RunRegistry(), ids: randomIds, clock: systemClock, logger });
  const seeder = new LocalProviderSeeder(stores, config, logger);

  const authenticators: Authenticator[] = [];
  if (cfg.auth.cfAccess) {
    authenticators.push(
      new CloudflareAccessAuthenticator({
        ...cfg.auth.cfAccess,
        allowedEmails: cfg.auth.allowedEmails,
        allowedServiceTokens: cfg.auth.allowedServiceTokens,
      }),
    );
  }
  authenticators.push(new BearerTokenAuthenticator(cfg.auth.apiToken));

  return { logger, stores, engine, catalog, config, chat, seeder, authenticators };
}
