import { existsSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { consoleLogger } from "@karakuri/core";
import { PluginManager } from "@karakuri/plugins";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "./app.js";
import { SqliteAuthSessionStore } from "./auth/sessions.js";
import { SqliteApiTokenStore } from "./auth/tokens.js";
import { loadConfig, pluginDataDir, pluginsConfigPath, pluginsDir, uploadsDir } from "./config.js";
import { createContainer } from "./container.js";
import { UploadStore } from "./uploads.js";
import { attachWebSockets } from "./ws.js";

const VERSION = "0.1.0";

const cfg = loadConfig();
const logger = consoleLogger(cfg.logLevel);

const db = openDatabase(cfg.dbPath);
const stores = createSqliteStores(db, cfg.secretKey);
const authSessions = new SqliteAuthSessionStore(db);
const apiTokens = new SqliteApiTokenStore(db);

const uploads = new UploadStore(uploadsDir(cfg.dataDir));
// 期限の切れたものを 1 時間ごとに消す
setInterval(() => uploads.sweep(), 60 * 60_000).unref();

const plugins = new PluginManager({
  pluginsDir: pluginsDir(cfg.dataDir),
  configPath: pluginsConfigPath(cfg.dataDir),
  dataDir: pluginDataDir(cfg.dataDir),
  logger,
  uploads,
});
plugins.attachStores(stores);
await plugins.load();

const c = createContainer(cfg, { stores, authSessions, apiTokens, logger, plugins });

c.auth.startPurge();
await c.seeder.run(cfg.localProviders);
await c.voice.seedLocalIfUnconfigured();
c.longTerm.start();
await c.tools.registerSystem();
void c.tools.refreshAll();
await c.questions.recover(); // 承認の後始末より前に
await c.approvals.recover(); // 順番待ちを再開する前に
await c.notifications.start((email) => !!email && cfg.oidc.allowedEmails.includes(email.toLowerCase()));
await c.bots.start();
void c.subscriptions.start().catch((e) => logger.error("subscriptions not started", { error: String(e) }));

void c.schedules.start().catch((e) => logger.error("schedules not started", { error: String(e) }));
void c.remoteTasks.start().catch((e) => logger.error("remote tasks not started", { error: String(e) }));
await plugins.startAll();

const app = createApp({
  config: c.config,
  chat: c.chat,
  bots: c.bots,
  memory: c.memory,
  search: c.search,
  longTerm: c.longTerm,
  tools: c.tools,
  shares: c.shares,
  skills: c.skills,
  approvals: c.approvals,
  questions: c.questions,
  apps: c.apps,
  subscriptions: c.subscriptions,
  schedules: c.schedules,
  notifications: c.notifications,
  plugins,
  voice: c.voice,
  focusVoices: c.focusVoices,
  uploads,
  hub: c.hub,
  logger,
  auth: c.auth,
  webDir: cfg.webDir,
  version: VERSION,
});

const server = serve({ fetch: app.fetch, hostname: cfg.host, port: cfg.port }, (info) => {
  logger.info(`karakuri ${VERSION} listening on http://${info.address}:${info.port}`, {
    dataDir: cfg.dataDir,
    publicUrls: cfg.publicUrls,
    oidcIssuer: cfg.oidc.issuer,
    web: existsSync(join(cfg.webDir, "index.html")) ? cfg.webDir : "未ビルド（pnpm build:web）",
  });
});
attachWebSockets(server, { auth: c.auth, voice: c.voice, logger, plugins });

const shutdown = () => {
  logger.info("shutting down");
  c.subscriptions.stop();
  c.schedules.stop();
  c.remoteTasks.stop();
  c.notifications.stop();
  const closed = Promise.allSettled([
    plugins.stopAll().catch((e) => logger.warn("plugins stop failed", { error: String(e) })),
    c.tools.closeAll().catch((e) => logger.warn("tools close failed", { error: String(e) })),
    c.longTerm.stop().catch((e) => logger.warn("long-term memory stop failed", { error: String(e) })),
  ]);
  server.close(() => void closed.then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
