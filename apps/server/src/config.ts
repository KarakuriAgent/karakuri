import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LocalProviderCandidate } from "@karakuri/core";

export const skillsDir = (dataDir: string) => join(dataDir, "skills");
export const pluginsDir = (dataDir: string) => join(dataDir, "plugins");
export const pluginsConfigPath = (dataDir: string) => join(dataDir, "plugins.json");
export const pluginDataDir = (dataDir: string) => join(dataDir, "plugin-data");
export const focusVoicesDir = (dataDir: string) => join(dataDir, "focus-voices");
export const voiceModelsDir = (dataDir: string) => join(dataDir, "voice-models");
export const uploadsDir = (dataDir: string) => join(dataDir, "uploads");

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  logLevel: "debug" | "info" | "warn" | "error";
  secretKey: Buffer;
  /** 公開 URL（カンマ区切りで複数可。先頭が正規） */
  publicUrls: string[];
  oidc: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    scopes: string;
    allowedEmails: string[];
    sessionTtlMs: number;
    allowInsecure: boolean;
  };
  /** ビルド済み Web クライアントの場所（無ければ配信しない） */
  webDir: string;
  localProviders: LocalProviderCandidate[];
  /** スマホのアプリへの通知（FCM）に使う、Firebase のサービスアカウントの JSON の場所。無ければアプリへは送らない */
  fcmServiceAccount?: string;
  /** speech.cpp を動かしている launchd の Label。あれば、登録した声の反映のために画面から再起動できる */
  speechLaunchdLabel?: string;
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
    modelDefaults: { contextWindow: 32768, maxTokens: 8192, thinking: { control: "effort" } },
  },
  ollama: {
    id: "ollama",
    kind: "openai-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelDefaults: { contextWindow: 8192, maxTokens: 4096 },
  },
};

/** データの置き場所と、秘密を暗号化する鍵。サーバーの外の道具（memory-eval など）もこれだけを使う */
export function loadStorage(env: Record<string, string | undefined> = process.env): Pick<ServerConfig, "dataDir" | "dbPath" | "secretKey"> {
  const dataDir = env.KARAKURI_DATA_DIR ?? join(homedir(), ".karakuri");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const secretKeyB64 = env.KARAKURI_SECRET_KEY ?? readOrCreate(join(dataDir, "master.key"), () => randomBytes(32).toString("base64"));
  const secretKey = Buffer.from(secretKeyB64, "base64");
  if (secretKey.length !== 32) throw new Error("KARAKURI_SECRET_KEY は base64 の 32 バイトにしてください");
  return { dataDir, dbPath: env.KARAKURI_DB ?? join(dataDir, "karakuri.db"), secretKey };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const { dataDir, dbPath, secretKey } = loadStorage(env);
  mkdirSync(skillsDir(dataDir), { recursive: true, mode: 0o700 }); // 最初は空。ユーザーが後から足す

  const required = (name: string) => {
    const v = env[name];
    if (!v) throw new Error(`${name} が未設定です（.env.example を参照）`);
    return v;
  };
  const publicUrls = list(required("KARAKURI_PUBLIC_URL")).map((u) => new URL(u).origin);
  const allowedEmails = list(required("KARAKURI_ALLOWED_EMAILS")).map((e) => e.toLowerCase());

  const localSel = env.KARAKURI_LOCAL_PROVIDERS ?? "omlx,ollama";
  const localProviders = localSel === "none" ? [] : list(localSel).flatMap((n) => (KNOWN_LOCAL_PROVIDERS[n] ? [KNOWN_LOCAL_PROVIDERS[n]] : []));

  return {
    host: env.KARAKURI_HOST ?? "127.0.0.1",
    port: Number(env.KARAKURI_PORT ?? 8670),
    dataDir,
    dbPath,
    logLevel: (env.KARAKURI_LOG_LEVEL as ServerConfig["logLevel"]) ?? "info",
    secretKey,
    publicUrls,
    oidc: {
      issuer: required("OIDC_ISSUER"),
      clientId: required("OIDC_CLIENT_ID"),
      clientSecret: env.OIDC_CLIENT_SECRET,
      scopes: env.OIDC_SCOPES ?? "openid email profile",
      allowedEmails,
      sessionTtlMs: Number(env.KARAKURI_SESSION_TTL_HOURS ?? 168) * 3600_000,
      allowInsecure: env.OIDC_ALLOW_INSECURE === "1",
    },
    webDir: env.KARAKURI_WEB_DIR ?? fileURLToPath(new URL("../../web/dist", import.meta.url)),
    localProviders,
    ...(env.KARAKURI_FCM_SERVICE_ACCOUNT ? { fcmServiceAccount: env.KARAKURI_FCM_SERVICE_ACCOUNT } : {}),
    ...(env.KARAKURI_SPEECH_LAUNCHD_LABEL ? { speechLaunchdLabel: env.KARAKURI_SPEECH_LAUNCHD_LABEL } : {}),
  };
}
