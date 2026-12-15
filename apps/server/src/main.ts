import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createContainer } from "./container.js";

const VERSION = "0.1.0";

const cfg = loadConfig();
const c = createContainer(cfg);
const { logger } = c;

if (cfg.auth.disabled) {
  logger.warn("⚠ 認証が無効です（KARAKURI_AUTH_DISABLED=1）。トンネル経由の公開と併用しないでください");
}
if (cfg.host !== "127.0.0.1" && cfg.host !== "localhost" && cfg.host !== "::1" && !cfg.auth.cfAccess) {
  logger.warn(`⚠ ${cfg.host} で待ち受けていますが Cloudflare Access の検証は無効です。Bearer トークンのみで保護されます`);
}

await c.seeder.run(cfg.localProviders);

const app = createApp({
  config: c.config,
  chat: c.chat,
  logger,
  authenticators: c.authenticators,
  authDisabled: cfg.auth.disabled,
  corsOrigins: cfg.corsOrigins,
  version: VERSION,
});

const server = serve({ fetch: app.fetch, hostname: cfg.host, port: cfg.port }, (info) => {
  logger.info(`karakuri ${VERSION} listening on http://${info.address}:${info.port}`, {
    dataDir: cfg.dataDir,
    auth: [...c.authenticators.map((a) => a.name), cfg.auth.disabled ? "DISABLED" : null].filter(Boolean),
    apiToken: cfg.auth.apiTokenSource === "file" ? `${cfg.dataDir}/api.key` : "env KARAKURI_API_TOKEN",
  });
});

const shutdown = () => {
  logger.info("shutting down");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
