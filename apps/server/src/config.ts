import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LocalProviderCandidate } from "@karakuri/core";

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  logLevel: "debug" | "info" | "warn" | "error";
  secretKey: Buffer;
  auth: {
    disabled: boolean;
    apiToken: string;
    apiTokenSource: "env" | "file";
    cfAccess?: { teamDomain: string; audiences: string[] };
    allowedEmails: string[];
    allowedServiceTokens: string[];
  };
  corsOrigins: string[];
  localProviders: LocalProviderCandidate[];
}

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** 初回はランダム値を作ってファイルに保存（パーミッション 600） */
function readOrCreate(path: string, create: () => string): string {
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const v = create();
  writeFileSync(path, v + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  return v;
}

/** 既知のローカル LLM サーバー */
export const KNOWN_LOCAL_PROVIDERS: Record<string, LocalProviderCandidate> = {
  omlx: {
    id: "omlx",
    kind: "openai-completions",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiKeyEnv: "OMLX_API_KEY",
    modelDefaults: { contextWindow: 32768, maxTokens: 8192 },
  },
  ollama: {
    id: "ollama",
    kind: "openai-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelDefaults: { contextWindow: 8192, maxTokens: 4096 },
  },
};

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const dataDir = env.KARAKURI_DATA_DIR ?? join(homedir(), ".karakuri");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const secretKeyB64 = env.KARAKURI_SECRET_KEY ?? readOrCreate(join(dataDir, "master.key"), () => randomBytes(32).toString("base64"));
  const secretKey = Buffer.from(secretKeyB64, "base64");
  if (secretKey.length !== 32) throw new Error("KARAKURI_SECRET_KEY は base64 の 32 バイトにしてください");

  const apiTokenSource = env.KARAKURI_API_TOKEN ? "env" : "file";
  const apiToken = env.KARAKURI_API_TOKEN ?? readOrCreate(join(dataDir, "api.key"), () => "krk_" + randomBytes(24).toString("base64url"));

  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const audiences = list(env.CF_ACCESS_AUD);
  if (teamDomain && audiences.length === 0) throw new Error("CF_ACCESS_TEAM_DOMAIN を設定したら CF_ACCESS_AUD も設定してください");

  const localSel = env.KARAKURI_LOCAL_PROVIDERS ?? "omlx,ollama";
  const localProviders = localSel === "none" ? [] : list(localSel).flatMap((n) => (KNOWN_LOCAL_PROVIDERS[n] ? [KNOWN_LOCAL_PROVIDERS[n]] : []));

  return {
    host: env.KARAKURI_HOST ?? "127.0.0.1",
    port: Number(env.KARAKURI_PORT ?? 8670),
    dataDir,
    dbPath: env.KARAKURI_DB ?? join(dataDir, "karakuri.db"),
    logLevel: (env.KARAKURI_LOG_LEVEL as ServerConfig["logLevel"]) ?? "info",
    secretKey,
    auth: {
      disabled: env.KARAKURI_AUTH_DISABLED === "1",
      apiToken,
      apiTokenSource,
      cfAccess: teamDomain ? { teamDomain, audiences } : undefined,
      allowedEmails: list(env.KARAKURI_ALLOWED_EMAILS).map((e) => e.toLowerCase()),
      allowedServiceTokens: list(env.KARAKURI_ALLOWED_SERVICE_TOKENS),
    },
    corsOrigins: list(env.KARAKURI_CORS_ORIGINS),
    localProviders,
  };
}
