import { existsSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createContainer } from "./container.js";

const VERSION = "0.1.0";

const cfg = loadConfig();
const c = createContainer(cfg);
const { logger } = c;

c.auth.startPurge();
await c.seeder.run(cfg.localProviders);
await c.tools.registerSystem();
void c.tools.refreshAll();
await c.approvals.recover(); // 順番待ちを再開する前に
await c.notifications.start((email) => !!email && cfg.oidc.allowedEmails.includes(email.toLowerCase()));
await c.bots.start();
void c.subscriptions.start().catch((e) => logger.error("subscriptions not started", { error: String(e) }));

void c.schedules.start().catch((e) => logger.error("schedules not started", { error: String(e) }));
void c.remoteTasks.start().catch((e) => logger.error("remote tasks not started", { error: String(e) }));

const app = createApp({
  config: c.config,
  chat: c.chat,
  bots: c.bots,
  memory: c.memory,
  tools: c.tools,
  skills: c.skills,
  approvals: c.approvals,
  questions: c.questions,
  apps: c.apps,
  subscriptions: c.subscriptions,
  schedules: c.schedules,
  notifications: c.notifications,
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

const shutdown = () => {
  logger.info("shutting down");
  c.subscriptions.stop();
  c.schedules.stop();
  c.remoteTasks.stop();
  c.notifications.stop();
  const closed = c.tools.closeAll().catch((e) => logger.warn("tools close failed", { error: String(e) }));
  server.close(() => void closed.then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
