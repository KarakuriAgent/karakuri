import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { VoiceProviderAdapter } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createChibiVoiceAdapter } from "@karakuri/voice-chibi";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { MemoryApiTokenStore } from "../src/auth/tokens.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const gguf = (tag: string) => Uint8Array.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, ...Buffer.from(tag)]);

describe("voice settings stay consistent", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "karakuri-voice-config-"));
    dirs.push(dataDir);
    const cfg: ServerConfig = {
      host: "127.0.0.1", port: 0, dataDir, dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32, 7), publicUrls: [ORIGIN],
      oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3_600_000, allowInsecure: true },
      webDir: "/nonexistent", localProviders: [],
    };
    const speech: VoiceProviderAdapter = {
      kind: "speech.cpp",
      openTranscription: () => Promise.reject(new Error("unused")),
      probe: async (p) => ({
        connected: true,
        models: [{ id: `${p.id}/haas`, providerId: p.id, modelId: "haas", name: "Haas", task: "asr", source: "remote" }],
        capabilities: { serverVad: true, transcriptMode: false, focusVoice: false, voiceCaption: false, instructions: false, speed: false, keywords: false },
      }),
    };
    const chibi = createChibiVoiceAdapter({
      modelsDir: join(dataDir, "chibi"),
      workerOverride: { inspect: async () => ({ voices: ["hikari"] }), synthesize: async () => ({ pcm: new Uint8Array(2), sampleRate: 24_000 }) },
    });
    const authSessions = new MemoryAuthSessionStore();
    const session = await authSessions.create({ sub: "u1", email: "me@example.com", name: "Me" }, 3_600_000);
    const stores = createMemoryStores();
    const container = createContainer(cfg, { stores, authSessions, apiTokens: new MemoryApiTokenStore(), logger: silent, voiceAdapters: [speech, chibi] });
    const app = createApp({ ...container, version: "test" });
    const call = async (method: string, path: string, b?: unknown) => {
      const r = await app.request(`${ORIGIN}${path}`, {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${session.token}`, origin: ORIGIN, ...(b ? { "content-type": "application/json" } : {}) },
        ...(b ? { body: JSON.stringify(b) } : {}),
      });
      return { status: r.status, body: (r.status === 204 ? undefined : await r.json()) as any };
    };
    const model = (id: string, task: "tts" | "asr" = "tts") =>
      chibi.uploadModel!({ id: "chibi", name: "chibi", kind: "chibi" }, { id, name: id, task, filename: `${id}.gguf`, bytes: gguf(id) });
    await stores.providers.upsert({ id: "p", name: "p", kind: "openai-completions", baseUrl: "http://127.0.0.1:1/v1" } as any);
    await stores.models.upsert({ id: "m", providerId: "p", modelId: "m", name: "m", contextWindow: 8192, maxTokens: 1024 } as any);
    const bot = (voice: unknown) => call("POST", "/v1/agents", { id: "b1", kind: "bot", name: "ボット", modelId: "m", systemPrompt: "x", voice });
    const providers = async () => (await call("GET", "/v1/voice/providers")).body.map((p: any) => p.provider.id);
    return { call, model, bot, providers, container, stores };
  }

  it("saves a bot's own provider and model, and refuses to delete a model in use unless forced", async () => {
    const { call, model, bot, stores } = await setup();
    await model("ft-hikari");
    const voice = { providerId: "chibi", modelId: "ft-hikari", voice: "hikari", speed: 1.2 };
    const made = await bot(voice);
    expect(made.status).toBe(201);
    expect((await stores.agents.get("b1"))?.voice).toEqual(voice);
    await call("PUT", "/v1/voice/config", { tts: { providerId: "chibi", modelId: "ft-hikari", voice: "hikari" } });

    const refused = await call("DELETE", "/v1/voice/providers/chibi/models/ft-hikari");
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("ボット");
    expect((await call("DELETE", "/v1/voice/providers/chibi/models/ft-hikari?force=true")).status).toBe(204);
    expect((await stores.agents.get("b1"))?.voice).toEqual({ providerId: "chibi", speed: 1.2 });
    const tts = (await call("GET", "/v1/settings")).body.voice.tts;
    expect(tts.modelId).toBeUndefined();
    expect(tts.voice).toBe("none");
  });

  it("does not bring back a deleted provider, and keeps the last one", async () => {
    const { call, providers } = await setup();
    await call("PUT", "/v1/voice/config", { enabled: true });
    expect(await providers()).toEqual(["speech-local", "chibi"]);
    expect((await call("DELETE", "/v1/voice/providers/chibi?force=true")).status).toBe(204);
    expect(await providers()).toEqual(["speech-local"]);
    expect((await call("DELETE", "/v1/voice/providers/speech-local?force=true")).status).toBe(400);

    await call("POST", "/v1/voice/providers", { id: "chibi", name: "chibi", kind: "chibi" });
    expect((await call("DELETE", "/v1/voice/providers/speech-local?force=true")).status).toBe(204);
    expect(await providers()).toEqual(["chibi"]);
  });

  it("keeps providers when an app that does not know them saves the settings", async () => {
    const { call, providers } = await setup();
    await call("POST", "/v1/voice/providers", { id: "speech-gpu", name: "GPU", kind: "speech.cpp", baseUrl: "http://127.0.0.1:8081" });
    await call("PUT", "/v1/voice/config", { asr: { providerId: "speech-gpu" }, tts: { providerId: "chibi", modelId: "chibi-tts:int4", voice: "yamato" } });
    const saved = await call("PUT", "/v1/settings", {
      voice: { enabled: true, kind: "speech.cpp", baseUrl: "http://127.0.0.1:9090", asr: { silenceDurationMs: 700 }, tts: { voice: "yamato" } },
    });
    expect(await providers()).toEqual(["speech-local", "chibi", "speech-gpu"]);
    expect(saved.body.voice.asr).toMatchObject({ providerId: "speech-gpu", silenceDurationMs: 700 });
    expect(saved.body.voice.tts).toMatchObject({ providerId: "chibi", modelId: "chibi-tts:int4" });
    expect(saved.body.voice.providers.map((p: any) => p.baseUrl)).toEqual(["http://127.0.0.1:8080", undefined, "http://127.0.0.1:9090"]);
  });

  it("does not report ready when the recognition provider cannot transcribe live", async () => {
    const { call, model } = await setup();
    await model("my-asr", "asr");
    await call("PUT", "/v1/voice/config", { asr: { providerId: "chibi", modelId: "my-asr" } });
    const s = (await call("GET", "/v1/voice/status")).body;
    expect(s.asrConnected).toBe(false);
    expect(s.error).toContain("対応していません");
  });
});
