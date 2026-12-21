import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  RealtimeTranscriptionEvents,
  RealtimeTranscriptionSession,
  VoiceProviderAdapter,
  VoiceProviderConfig,
} from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createChibiVoiceAdapter } from "@karakuri/voice-chibi";
import { createApp } from "../src/app.js";
import { createContainer } from "../src/container.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { MemoryApiTokenStore } from "../src/auth/tokens.js";
import type { ServerConfig } from "../src/config.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };

function makeFakeGguf(tag: string): Uint8Array {
  const body = Buffer.from(tag, "utf8");
  const out = new Uint8Array(8 + body.byteLength);
  out.set([0x47, 0x47, 0x55, 0x46, 0x03, 0x00, 0x00, 0x00], 0);
  out.set(body, 8);
  return out;
}

describe("Voice multi-provider API & FT model upload", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "karakuri-voice-prov-"));
    dirs.push(dataDir);

    const cfg: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      dataDir,
      dbPath: ":memory:",
      logLevel: "error",
      secretKey: Buffer.alloc(32, 7),
      publicUrls: [ORIGIN],
      oidc: {
        issuer: "http://idp.invalid",
        clientId: "x",
        scopes: "openid email",
        allowedEmails: ["me@example.com"],
        sessionTtlMs: 3_600_000,
        allowInsecure: true,
      },
      webDir: "/nonexistent",
      localProviders: [],
    };

    const synthCalls: Array<{ providerKind: string; modelId?: string; voice: string; text: string }> = [];

    // speech.cpp: ASR + VAD のみ起動（TTS モデル無し）を模擬
    const fakeSpeechAdapter: VoiceProviderAdapter = {
      kind: "speech.cpp",
      async probe(provider: VoiceProviderConfig) {
        if (provider.kind !== "speech.cpp") {
          return { connected: false, models: [], capabilities: { serverVad: false, transcriptMode: false, focusVoice: false, voiceCaption: false, instructions: false, speed: false, keywords: false } };
        }
        return {
          connected: true,
          models: [
            {
              id: `${provider.id}/haas-ja-v1.5`,
              providerId: provider.id,
              modelId: "haas-ja-v1.5",
              name: "Haas-ja-v1.5",
              task: "asr",
              source: "remote",
              sampleRate: 16_000,
              options: ["transcript_mode", "keywords"],
            },
            {
              id: `${provider.id}/silero-vad`,
              providerId: provider.id,
              modelId: "silero-vad",
              name: "silero-vad",
              task: "vad",
              source: "remote",
              sampleRate: 16_000,
            },
          ],
          capabilities: {
            serverVad: true,
            transcriptMode: true,
            focusVoice: false,
            voiceCaption: false,
            instructions: false,
            speed: false,
            keywords: true,
          },
        };
      },
      async openTranscription(_req, _events: RealtimeTranscriptionEvents): Promise<RealtimeTranscriptionSession> {
        return { appendAudio() {}, commit() {}, clear() {}, close() {} };
      },
      async synthesize(req) {
        synthCalls.push({ providerKind: "speech.cpp", modelId: req.modelId, voice: req.tts.voice, text: req.text });
        async function* chunks() {
          yield new Uint8Array([1, 2, 3, 4]);
        }
        return { sampleRate: 48_000, chunks: chunks() };
      },
    };

    const chibiAdapter = createChibiVoiceAdapter({
      modelsDir: join(dataDir, "voice-models", "chibi"),
      fetch: async (input) => {
        const url = String(input);
        if (url === "https://models.example/ft-char.gguf") {
          return new Response(Buffer.from(makeFakeGguf("char-voice")), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
      workerOverride: {
        async inspect(_task, bytes) {
          if (bytes[0] !== 0x47) throw new Error("invalid gguf");
          return { voices: ["hikari"], sampleRate: 24_000 };
        },
        async synthesize(req) {
          synthCalls.push({ providerKind: "chibi", modelId: req.modelKey, voice: req.voice ?? "", text: req.text });
          return { pcm: new Uint8Array(960), sampleRate: 24_000 };
        },
      },
    });

    // chibi の synthesize テストで公式 words.tsv ダウンロードを避けるため、synthesize だけモックラッパーで受ける
    const wrappedChibi: VoiceProviderAdapter = {
      ...chibiAdapter,
      async synthesize(req) {
        synthCalls.push({ providerKind: "chibi", modelId: req.modelId, voice: req.tts.voice, text: req.text });
        async function* chunks() {
          yield new Uint8Array(64);
        }
        return { sampleRate: 24_000, chunks: chunks() };
      },
    };

    const stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    const apiTokens = new MemoryApiTokenStore();
    const session = await authSessions.create({ sub: "u1", email: "me@example.com", name: "Me" }, 3_600_000);
    const cookie = `${SESSION_COOKIE}=${session.token}`;

    const container = createContainer(cfg, {
      stores,
      authSessions,
      apiTokens,
      logger: silent,
      voiceAdapters: [fakeSpeechAdapter, wrappedChibi],
    });
    const app = createApp({ ...container, version: "test" });

    const req = (path: string, init?: RequestInit) =>
      app.request(`http://karakuri.test${path}`, {
        ...init,
        headers: {
          cookie,
          origin: ORIGIN,
          ...(init?.headers ?? {}),
        },
      });

    return { req, container, synthCalls, chibiAdapter };
  }

  it("manages voice providers, uploads & imports FT .gguf models, and runs hybrid ASR(speech.cpp) + TTS(chibi)", async () => {
    const { req, container, synthCalls, chibiAdapter } = await setup();

    // 1. 自動検出: speech.cpp は ASR+VAD のみなので、TTS には自動で内蔵 chibi が選ばれる
    await container.voice.seedLocalIfUnconfigured();
    const statusRes = await req("/v1/voice/status");
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as any;
    expect(status.enabled).toBe(true);
    expect(status.connected).toBe(true);
    expect(status.asrConnected).toBe(true);
    expect(status.ttsConnected).toBe(true);
    expect(status.asrProviderId).toBe("speech-local");
    expect(status.ttsProviderId).toBe("chibi");
    expect(status.models.asr.id).toBe("haas-ja-v1.5");
    expect(status.models.vad.id).toBe("silero-vad");
    expect(status.models.tts.id).toBe("chibi-tts:int8");

    // 2. プロバイダー追加・一覧・probe
    const addRes = await req("/v1/voice/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "speech-gpu", name: "GPU Speech", kind: "speech.cpp", baseUrl: "http://127.0.0.1:8081" }),
    });
    expect(addRes.status).toBe(201);

    const listProvRes = await req("/v1/voice/providers");
    expect(listProvRes.status).toBe(200);
    const providers = (await listProvRes.json()) as any[];
    expect(providers.map((p) => p.provider.id)).toContain("speech-gpu");
    expect(providers.map((p) => p.provider.id)).toContain("chibi");

    // 3. FT .gguf モデルを multipart/form-data でアップロード
    const form = new FormData();
    form.set("file", new File([Buffer.from(makeFakeGguf("ft-hikari"))], "hikari-int8.gguf"));
    form.set("id", "ft-hikari");
    form.set("name", "Hikari FT");
    form.set("task", "tts");
    const uploadRes = await req("/v1/voice/providers/chibi/models/upload", {
      method: "POST",
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as any;
    expect(uploaded.modelId).toBe("ft-hikari");
    expect(uploaded.voices).toEqual(["hikari"]);

    // 不正ファイルは 400 で拒否
    const badForm = new FormData();
    badForm.set("file", new File([Buffer.from("not-a-gguf-file")], "bad.gguf"));
    const badRes = await req("/v1/voice/providers/chibi/models/upload", { method: "POST", body: badForm });
    expect(badRes.status).toBe(400);

    // 4. URL インポート
    const urlRes = await req("/v1/voice/providers/chibi/models/import-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://models.example/ft-char.gguf", id: "ft-char", name: "Char FT", task: "tts" }),
    });
    expect(urlRes.status).toBe(201);

    // 5. 全モデル一覧（task=tts で絞り込み）
    const modelsRes = await req("/v1/voice/models?task=tts");
    expect(modelsRes.status).toBe(200);
    const ttsModels = (await modelsRes.json()) as any[];
    expect(ttsModels.some((m) => m.modelId === "ft-hikari")).toBe(true);
    expect(ttsModels.some((m) => m.modelId === "ft-char")).toBe(true);
    expect(ttsModels.some((m) => m.modelId === "chibi-tts:int8")).toBe(true);

    // 6. PUT /v1/voice/config で既定 TTS を FT モデルへ切り替え、POST /v1/voice/tts で合成
    const cfgRes = await req("/v1/voice/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tts: { providerId: "chibi", modelId: "ft-hikari", voice: "hikari", speed: 1.1 },
      }),
    });
    expect(cfgRes.status).toBe(200);

    const ttsRes = await req("/v1/voice/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "テスト読み上げです" }),
    });
    expect(ttsRes.status).toBe(200);
    expect(ttsRes.headers.get("x-sample-rate")).toBe("24000");
    expect(synthCalls.at(-1)).toEqual({
      providerKind: "chibi",
      modelId: "ft-hikari",
      voice: "hikari",
      text: "テスト読み上げです",
    });

    // 7. 使用中プロバイダーは force 無しで 409、未使用プロバイダーは 204 で削除可
    const delInUse = await req("/v1/voice/providers/chibi", { method: "DELETE" });
    expect(delInUse.status).toBe(409);
    const delUnused = await req("/v1/voice/providers/speech-gpu", { method: "DELETE" });
    expect(delUnused.status).toBe(204);

    // 8. カスタムモデルの更新と削除
    const patchRes = await req("/v1/voice/providers/chibi/models/ft-char", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Char FT v2" }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as any).name).toBe("Char FT v2");

    const delModelRes = await req("/v1/voice/providers/chibi/models/ft-char", { method: "DELETE" });
    expect(delModelRes.status).toBe(204);

    // 9. 旧形式の VoiceSettings（kind + baseUrl 直下）を PUT /v1/settings で送っても自動で新形式に正規化される
    const legacyRes = await req("/v1/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        voice: {
          enabled: true,
          kind: "speech.cpp",
          baseUrl: "http://127.0.0.1:8080/",
          asr: { silenceDurationMs: 600 },
          tts: { voice: "none" },
        },
      }),
    });
    expect(legacyRes.status).toBe(200);
    const savedSettings = (await legacyRes.json()) as any;
    expect(savedSettings.voice.providers[0].baseUrl).toBe("http://127.0.0.1:8080");
    expect(savedSettings.voice.asr.providerId).toBe("speech-local");
    expect(savedSettings.voice.asr.vadEnabled).toBe(true);

    await chibiAdapter.close();
  });
});
