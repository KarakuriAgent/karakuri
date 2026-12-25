import { serve, type ServerType } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import type {
  RealtimeTranscriptionEvents,
  RealtimeTranscriptionSession,
  SpeechBackend,
  VoiceServerEvent,
} from "@karakuri/core";
import { voiceApprovalAnswer, voiceApprovalDetail } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "../src/app.js";
import { createContainer } from "../src/container.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { SqliteApiTokenStore } from "../src/auth/tokens.js";
import type { ServerConfig } from "../src/config.js";
import { attachWebSockets } from "../src/ws.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };

const cfg: ServerConfig = {
  host: "127.0.0.1",
  port: 0,
  dataDir: "/nonexistent",
  dbPath: ":memory:",
  logLevel: "error",
  secretKey: Buffer.alloc(32, 9),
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

class FakeSpeechBackend implements SpeechBackend {
  readonly kind = "speech.cpp" as const;
  events: RealtimeTranscriptionEvents | null = null;
  appendedBytes = 0;
  lastKeywords: string[] = [];
  synthesizedTexts: string[] = [];
  ttsDelayMs = 0;
  ttsModel: { id: string; name: string; sampleRate: number; architecture?: string; version?: string } = {
    id: "irodori-v5",
    name: "Irodori-TTS-v5",
    sampleRate: 48_000,
    architecture: "irodori-tts",
    version: "v5",
  };
  irodoriV5Tags = true;

  async probe() {
    return {
      connected: true,
      models: {
        tts: this.ttsModel,
        asr: { id: "haas-ja", name: "Haas-ja-v1.5", sampleRate: 16_000 },
        vad: { id: "silero-vad", name: "silero-vad", sampleRate: 16_000 },
      },
      voices: ["none", "assistant_a"],
      capabilities: {
        serverVad: true,
        transcriptMode: true,
        focusVoice: true,
        voiceCaption: true,
        instructions: true,
        speed: true,
        keywords: true,
        irodoriV5Tags: this.irodoriV5Tags,
      },
    };
  }

  async openTranscription(
    opts: { baseUrl: string; asr: unknown; keywords?: string[] },
    events: RealtimeTranscriptionEvents,
  ): Promise<RealtimeTranscriptionSession> {
    this.events = events;
    this.lastKeywords = opts.keywords ?? [];
    return {
      appendAudio: (pcm) => {
        this.appendedBytes += pcm.byteLength;
      },
      commit: () => {},
      clear: () => {},
      close: () => {
        if (this.events === events) this.events = null;
      },
    };
  }

  async synthesize(req: { text: string; signal?: AbortSignal }) {
    this.synthesizedTexts.push(req.text);
    const delay = this.ttsDelayMs;
    async function* gen() {
      if (delay > 0) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delay);
          req.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      }
      if (req.signal?.aborted) return;
      // 480 samples @ 48kHz = 10ms = 960 bytes
      yield new Uint8Array(960);
    }
    return { sampleRate: 48_000, chunks: gen() };
  }
}

describe("Voice mode, Personal API Tokens, and WS /v1/voice", () => {
  let faux: FauxProviderRegistration;
  let server: ServerType | null = null;

  beforeEach(() => {
    faux = registerFauxProvider({
      api: "faux-voice",
      provider: "faux",
      models: [{ id: "faux-1" }],
      tokensPerSecond: 100_000,
    });
  });

  afterEach(async () => {
    faux.unregister();
    if (server) {
      const s = server;
      server = null;
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it("issues, verifies, and revokes Personal API Tokens (krk_...) across SQLite and HTTP", async () => {
    const db = openDatabase(":memory:");
    const stores = createSqliteStores(db, cfg.secretKey);
    const authSessions = new MemoryAuthSessionStore();
    const apiTokens = new SqliteApiTokenStore(db);
    const speech = new FakeSpeechBackend();
    const c = createContainer(cfg, { stores, authSessions, apiTokens, speech, logger: silent });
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
      voice: c.voice,
      hub: c.hub,
      logger: silent,
      auth: c.auth,
      version: "test",
    });

    const session = await authSessions.create({ sub: "u1", email: "me@example.com", name: "Kohei" }, 3_600_000);
    const created = await app.request("/v1/tokens", {
      method: "POST",
      headers: {
        cookie: `${SESSION_COOKIE}=${session.token}`,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ label: "Pixel 9 + G2" }),
    });
    expect(created.status).toBe(201);
    const { token, item } = (await created.json()) as { token: string; item: { id: string; label: string } };
    expect(token.startsWith("krk_")).toBe(true);
    expect(item.label).toBe("Pixel 9 + G2");

    // Verify Bearer auth works WITHOUT Origin header (native mobile client)
    const meRes = await app.request("/v1/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({ email: "me@example.com", via: "bearer" });

    // State-changing POST with Bearer also works without Origin header
    const probeRes = await app.request("/v1/voice/test", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(probeRes.status).toBe(200);
    expect(((await probeRes.json()) as { connected: boolean }).connected).toBe(true);

    // Revoke token and verify immediate 401
    const delRes = await app.request(`/v1/tokens/${item.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(204);

    const afterDel = await app.request("/v1/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(afterDel.status).toBe(401);
  });

  it("streams full-duplex voice call over WS /v1/voice, preserves systemPrompt cache, handles 2-stage barge-in, and records call markers", async () => {
    const stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    const speech = new FakeSpeechBackend();
    const c = createContainer(cfg, { stores, authSessions, speech, logger: silent });
    await c.voice.seedLocalIfUnconfigured();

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
      voice: c.voice,
      hub: c.hub,
      logger: silent,
      auth: c.auth,
      version: "test",
    });

    const session = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3_600_000);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: {
          cookie: `${SESSION_COOKIE}=${session.token}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const txt = await res.text();
      return { status: res.status, json: txt ? JSON.parse(txt) : undefined };
    };

    await call("POST", "/v1/providers", { id: "faux", kind: "faux-voice", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 16_000, maxTokens: 1000 });
    await call("POST", "/v1/agents", { id: "chat", name: "Chat", modelId: "faux/faux-1" });
    await call("POST", "/v1/agents", { id: "dog", name: "アルゴリズムの犬", modelId: "faux/faux-1", systemPrompt: "犬の秘書です。" });

    const { token: apiToken } = (await call("POST", "/v1/tokens", { label: "Android" })).json;

    // Start real HTTP + WS server
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    attachWebSockets(server, { auth: c.auth, voice: c.voice, logger: silent });
    await new Promise((r) => server!.once("listening", r));
    const port = (server.address() as AddressInfo).port;

    // Capture LLM system prompts & messages to prove systemPrompt prefix cache stability and mode="voice" tag
    const seenSystemPrompts: string[] = [];
    const seenLastUserTexts: string[] = [];

    const extractText = (content: unknown) =>
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((p: { text?: string }) => p.text ?? "").join("")
          : String(content);

    // 1) Normal text turn before voice call
    faux.setResponses([
      (ctx) => {
        seenSystemPrompts.push(ctx.systemPrompt ?? "");
        const last = ctx.messages.at(-1) as { content: unknown };
        seenLastUserTexts.push(extractText(last.content));
        return fauxAssistantMessage("テキストの返事です。");
      },
      // 2) Voice turn 1 (2 sentences to verify sentence-level ahead-of-time TTS + 48k->24k downsampling)
      (ctx) => {
        seenSystemPrompts.push(ctx.systemPrompt ?? "");
        const last = ctx.messages.at(-1) as { content: unknown };
        seenLastUserTexts.push(extractText(last.content));
        // Ensure call.started marker is NOT sent to LLM!
        expect(ctx.messages.length).toBe(3); // user1, assistant1, user2(voice)
        return fauxAssistantMessage("一文目の返答です。二文目の返答です。");
      },
      // 3) Voice turn 2 after barge-in
      (ctx) => {
        seenSystemPrompts.push(ctx.systemPrompt ?? "");
        return fauxAssistantMessage("大阪の天気に切り替えますね。");
      },
    ]);

    await call("POST", "/v1/bots/dog/chat/messages", { text: "事前のテキスト発言" });
    await vi.waitFor(async () => {
      expect((await call("GET", "/v1/bots/dog/chat")).json.activeRunId).toBeNull();
    });

    // Connect WebSocket with Bearer token
    const WsCtor = (globalThis as unknown as { WebSocket: new (url: string, opts?: unknown) => any }).WebSocket;
    const ws = new WsCtor(`ws://127.0.0.1:${port}/v1/voice`, {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    ws.binaryType = "arraybuffer";

    const receivedEvents: VoiceServerEvent[] = [];
    let receivedBinaryBytes = 0;

    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", (e: unknown) => reject(e));
    });

    ws.addEventListener("message", (ev: { data: unknown }) => {
      if (ev.data instanceof ArrayBuffer) {
        receivedBinaryBytes += ev.data.byteLength;
      } else if (typeof ev.data === "string") {
        receivedEvents.push(JSON.parse(ev.data) as VoiceServerEvent);
      }
    });

    ws.send(
      JSON.stringify({
        type: "session.start",
        target: { kind: "bot", botId: "dog" },
        inputSampleRate: 16_000,
        preferredOutputSampleRate: 24_000,
      }),
    );

    await vi.waitFor(() => {
      expect(receivedEvents.some((e) => e.type === "session.ready")).toBe(true);
    });
    const readyEv = receivedEvents.find((e) => e.type === "session.ready") as Extract<
      VoiceServerEvent,
      { type: "session.ready" }
    >;
    expect(readyEv.agentName).toBe("アルゴリズムの犬");
    expect(readyEv.outputSampleRate).toBe(24_000);
    expect(speech.lastKeywords).toContain("アルゴリズムの犬");

    // Stream binary 16kHz PCM audio
    ws.send(new Uint8Array(640));
    await vi.waitFor(() => expect(speech.appendedBytes).toBe(640));

    // Simulate user speaking turn 1
    speech.events!.onSpeechStarted();
    speech.events!.onTranscript("今日の東京の", false);
    speech.events!.onTranscript("今日の東京の天気は？", true);

    await vi.waitFor(() => {
      const ends = receivedEvents.filter((e) => e.type === "tts.segment_end");
      expect(ends.length).toBe(2);
    });

    expect(speech.synthesizedTexts).toEqual(["一文目の返答です。", "二文目の返答です。"]);
    // 2 segments * (480 samples @ 48k -> ~240 samples @ 24k = ~480 bytes each)
    expect(receivedBinaryBytes).toBeGreaterThan(800);
    expect(receivedBinaryBytes % 2).toBe(0);

    // Verify systemPrompt stayed 100% identical between text mode and voice mode (omlx KV cache safe!)
    expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0]);
    expect(seenLastUserTexts[0]).not.toContain('mode="voice"');
    expect(seenLastUserTexts[1]).toContain('mode="voice"');

    // Simulate 2-stage barge-in while client is still playing segment 2 (before playback_finished):
    // Stage 1: Cough / noise triggers speech_started -> tts.clear, then empty transcript "" -> NO LLM turn!
    const synthCountBeforeNoise = speech.synthesizedTexts.length;
    speech.events!.onSpeechStarted();
    await vi.waitFor(() => {
      expect(receivedEvents.some((e) => e.type === "tts.clear" && e.reason === "barge_in")).toBe(true);
    });
    speech.events!.onTranscript("   ", true);

    // Stage 2: Real barge-in speech
    speech.events!.onSpeechStarted();
    speech.events!.onTranscript("やっぱり大阪で教えて", true);
    await vi.waitFor(() => {
      expect(speech.synthesizedTexts.length).toBe(synthCountBeforeNoise + 1);
    });
    expect(speech.synthesizedTexts.at(-1)).toBe("大阪の天気に切り替えますね。");

    // Hang up and verify call start & end markers are saved in chat history
    ws.send(JSON.stringify({ type: "session.stop" }));
    await vi.waitFor(() => {
      expect(c.voice.hasActiveSession()).toBe(false);
    });
    ws.close();

    const msgs = (await call("GET", "/v1/bots/dog/chat/messages")).json.messages as Array<{
      role: string;
      meta: { voice?: boolean; call?: { event: string; durationSeconds?: number } };
    }>;
    const callMarkers = msgs.filter((m) => m.meta.call);
    expect(callMarkers.map((m) => m.meta.call?.event)).toEqual(["started", "ended"]);
    const voiceUserMsgs = msgs.filter((m) => m.role === "user" && m.meta.voice);
    expect(voiceUserMsgs.length).toBe(2);
    const voiceAssistantMsgs = msgs.filter((m) => m.role === "assistant" && m.meta.voice);
    expect(voiceAssistantMsgs.length).toBe(2);
  });

  it("attaches the voice guide to the first message of each call (Irodori v5 rules only with Irodori v5), keeps the system prompt fixed, carries tags across segments, and strips tags from subtitles", async () => {
    const stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    const speech = new FakeSpeechBackend();
    const c = createContainer(cfg, { stores, authSessions, speech, logger: silent });
    await c.voice.seedLocalIfUnconfigured();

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
      voice: c.voice,
      hub: c.hub,
      logger: silent,
      auth: c.auth,
      version: "test",
    });

    const session = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3_600_000);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: {
          cookie: `${SESSION_COOKIE}=${session.token}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const txt = await res.text();
      return { status: res.status, json: txt ? JSON.parse(txt) : undefined };
    };

    await call("POST", "/v1/providers", { id: "faux", kind: "faux-voice", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 16_000, maxTokens: 1000 });
    await call("POST", "/v1/agents", { id: "chat", name: "Chat", modelId: "faux/faux-1" });
    await call("POST", "/v1/agents", { id: "kanon", name: "花音", modelId: "faux/faux-1", systemPrompt: "花音です。" });
    const { token: apiToken } = (await call("POST", "/v1/tokens", { label: "Test" })).json;

    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    attachWebSockets(server, { auth: c.auth, voice: c.voice, logger: silent });
    await new Promise((r) => server!.once("listening", r));
    const port = (server.address() as AddressInfo).port;
    const WsCtor = (globalThis as unknown as { WebSocket: new (url: string, opts?: unknown) => any }).WebSocket;

    const seenSystemPrompts: string[] = [];
    const seenUserTexts: string[][] = [];
    const record = (ctx: { systemPrompt?: string; messages: Array<{ role: string; content: unknown }> }) => {
      seenSystemPrompts.push(ctx.systemPrompt ?? "");
      seenUserTexts.push(
        ctx.messages
          .filter((m) => m.role === "user")
          .map((m) =>
            typeof m.content === "string"
              ? m.content
              : (m.content as Array<{ type: string; text?: string }>).map((c) => (c.type === "text" ? (c.text ?? "") : "")).join(""),
          ),
      );
    };
    faux.setResponses([
      // Turn 1: Irodori v5 active -> tagged multi-sentence output with <soft> spanning two sentences
      (ctx) => {
        record(ctx);
        return fauxAssistantMessage(
          "<soft>[gentle, breathy]おかえりなさい。[soft breathy sigh]今日も一日、お疲れさま。</soft>",
        );
      },
      // Turn 2: same call -> no guide attached again
      (ctx) => {
        record(ctx);
        return fauxAssistantMessage("[calm, conversational]うん、聞いてるよ。");
      },
      // Turn 2: Non-Irodori v5 (Qwen3-TTS) active -> prompt must NOT include Irodori v5 guide, stray tags stripped
      (ctx) => {
        record(ctx);
        return fauxAssistantMessage("[gentle, breathy]<soft>普通の音声モデルです。[OK] です。</soft>");
      },
    ]);

    // 1) Connect with Irodori v5
    const ws1 = new WsCtor(`ws://127.0.0.1:${port}/v1/voice`, {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    try {
      const ev1: VoiceServerEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        ws1.addEventListener("open", () => resolve());
        ws1.addEventListener("error", (e: unknown) => reject(e));
      });
      ws1.addEventListener("message", (ev: { data: unknown }) => {
        if (typeof ev.data === "string") ev1.push(JSON.parse(ev.data) as VoiceServerEvent);
      });
      ws1.send(JSON.stringify({ type: "session.start", target: { kind: "bot", botId: "kanon" }, inputSampleRate: 24_000 }));
      await vi.waitFor(() => expect(ev1.some((e) => e.type === "session.ready")).toBe(true));

      speech.events!.onTranscript("ただいま", true);
      await vi.waitFor(() => expect(ev1.filter((e) => e.type === "tts.segment_end").length).toBe(2));

      // The guide rides on the first voice message, not on the system prompt
      expect(seenSystemPrompts[0]).not.toContain("Irodori-TTS v5");
      expect(seenSystemPrompts[0]).not.toContain("END_SESSION");
      const firstUser = seenUserTexts[0]!.at(-1)!;
      expect(firstUser).toContain("<voice-guide>");
      expect(firstUser).toContain("[[END_SESSION]]");
      expect(firstUser).toContain("Irodori-TTS v5");
      // TTS received balanced tags with <soft> and [gentle, breathy] carried over cleanly
      expect(speech.synthesizedTexts).toEqual([
        "<soft>[gentle, breathy]おかえりなさい。</soft>",
        "[soft breathy sigh]<soft>[gentle, breathy]今日も一日、お疲れさま。</soft>",
      ]);
      // Subtitles sent to client have ALL tags stripped
      const subtitles1 = ev1
        .filter((e): e is Extract<VoiceServerEvent, { type: "tts.segment_start" }> => e.type === "tts.segment_start")
        .map((e) => e.text);
      expect(subtitles1).toEqual(["おかえりなさい。", "今日も一日、お疲れさま。"]);

      // Second message in the same call: no guide, and the earlier message is rendered identically (cache stays warm)
      speech.events!.onTranscript("聞いてる？", true);
      await vi.waitFor(() => expect(ev1.filter((e) => e.type === "tts.segment_end").length).toBe(3));
      expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0]);
      expect(seenUserTexts[1]!.at(-1)).not.toContain("<voice-guide>");
      expect(seenUserTexts[1]!.at(-2)).toBe(firstUser);

      ws1.send(JSON.stringify({ type: "session.stop" }));
      await vi.waitFor(() => expect(c.voice.hasActiveSession()).toBe(false));
    } finally {
      ws1.close();
    }

    // 2) Switch speech.cpp to Qwen3-TTS (NOT Irodori v5)
    speech.ttsModel = { id: "qwen3-tts-0.6b", name: "Qwen3-TTS-0.6B", sampleRate: 24_000, architecture: "qwen3-tts", version: "1.0" };
    speech.irodoriV5Tags = false;
    speech.synthesizedTexts = [];

    const ws2 = new WsCtor(`ws://127.0.0.1:${port}/v1/voice`, {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    try {
      const ev2: VoiceServerEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        ws2.addEventListener("open", () => resolve());
        ws2.addEventListener("error", (e: unknown) => reject(e));
      });
      ws2.addEventListener("message", (ev: { data: unknown }) => {
        if (typeof ev.data === "string") ev2.push(JSON.parse(ev.data) as VoiceServerEvent);
      });
      ws2.send(JSON.stringify({ type: "session.start", target: { kind: "bot", botId: "kanon" }, inputSampleRate: 24_000 }));
      await vi.waitFor(() => expect(ev2.some((e) => e.type === "session.ready")).toBe(true));

      speech.events!.onTranscript("テスト", true);
      await vi.waitFor(() => expect(ev2.filter((e) => e.type === "tts.segment_end").length).toBe(2));

      // New call: the basic guide is attached again, without the Irodori v5 rules. The system prompt never changes
      expect(seenSystemPrompts[2]).toBe(seenSystemPrompts[0]);
      const callTwoUser = seenUserTexts[2]!.at(-1)!;
      expect(callTwoUser).toContain("<voice-guide>");
      expect(callTwoUser).toContain("[[END_SESSION]]");
      expect(callTwoUser).not.toContain("Irodori-TTS v5");
      expect(seenUserTexts[2]![0]).toBe(seenUserTexts[0]!.at(-1));
      // Stray (lowercase) tags are stripped before non-Irodori TTS; ordinary bracketed text like [OK] is kept
      expect(speech.synthesizedTexts).toEqual(["普通の音声モデルです。", "[OK] です。"]);

      ws2.send(JSON.stringify({ type: "session.stop" }));
      await vi.waitFor(() => expect(c.voice.hasActiveSession()).toBe(false));
    } finally {
      ws2.close();
    }
  });
  it("does not read the old answer after an interruption, even while the old run is still stopping", async () => {
    const stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    const speech = new FakeSpeechBackend();
    const c = createContainer(cfg, { stores, authSessions, speech, logger: silent });
    await c.voice.seedLocalIfUnconfigured();
    const app = createApp({
      config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills,
      approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions,
      schedules: c.schedules, notifications: c.notifications, voice: c.voice, hub: c.hub, logger: silent,
      auth: c.auth, version: "test",
    });
    const session = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3_600_000);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${session.token}`, origin: ORIGIN, "content-type": "application/json" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const txt = await res.text();
      return { status: res.status, json: txt ? JSON.parse(txt) : undefined };
    };
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-voice", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 16_000, maxTokens: 1000 });
    await call("POST", "/v1/agents", { id: "chat", name: "Chat", modelId: "faux/faux-1" });
    await call("POST", "/v1/agents", { id: "kanon", name: "花音", modelId: "faux/faux-1", systemPrompt: "花音です。" });
    const { token: apiToken } = (await call("POST", "/v1/tokens", { label: "Test" })).json;

    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    attachWebSockets(server, { auth: c.auth, voice: c.voice, logger: silent });
    await new Promise((r) => server!.once("listening", r));
    const port = (server.address() as AddressInfo).port;
    const WsCtor = (globalThis as unknown as { WebSocket: new (url: string, opts?: unknown) => any }).WebSocket;

    faux.setResponses([
      fauxAssistantMessage("新しい答えです。"),
      fauxAssistantMessage("二つ目の新しい答えです。"),
      fauxAssistantMessage("三つ目の新しい答えです。"),
    ]);

    const ws = new WsCtor(`ws://127.0.0.1:${port}/v1/voice`, { headers: { Authorization: `Bearer ${apiToken}` } });
    try {
      const ev: VoiceServerEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", (e: unknown) => reject(e));
      });
      ws.addEventListener("message", (m: { data: unknown }) => {
        if (typeof m.data === "string") ev.push(JSON.parse(m.data) as VoiceServerEvent);
      });
      ws.send(JSON.stringify({ type: "session.start", target: { kind: "bot", botId: "kanon" }, inputSampleRate: 24_000 }));
      await vi.waitFor(() => expect(ev.some((e) => e.type === "session.ready")).toBe(true));
      const ready = ev.find((e): e is Extract<VoiceServerEvent, { type: "session.ready" }> => e.type === "session.ready")!;
      // 止める指示を受けても、しばらく文を出し続ける実行（abort が非同期で効くまでの間）を hub に直接流して再現する
      const emitRun = (event: Parameters<typeof c.hub.publish>[0] extends { event: infer E } ? E : never) =>
        c.hub.publish({ sessionId: ready.sessionId, agentId: ready.agentId, event } as Parameters<typeof c.hub.publish>[0]);
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const clears = () => ev.filter((e) => e.type === "tts.clear").length;

      // 1) 読み上げ中の実行に割り込む。止めている間に届いた続きと、最後に残った文は読まない
      emitRun({ type: "run.started", runId: "run_old1", sessionId: ready.sessionId } as never);
      emitRun({ type: "text.delta", runId: "run_old1", messageId: "m1", delta: "古い答えの一文目です。" } as never);
      await vi.waitFor(() => expect(speech.synthesizedTexts).toContain("古い答えの一文目です。"));
      speech.events!.onTranscript("やっぱり別の話", true);
      await vi.waitFor(() => expect(clears()).toBe(1));
      emitRun({ type: "text.delta", runId: "run_old1", messageId: "m1", delta: "古い答えの続きです。まだ書き" } as never);
      emitRun({ type: "run.failed", runId: "run_old1", error: "aborted", aborted: true } as never);
      await vi.waitFor(() => expect(speech.synthesizedTexts).toContain("新しい答えです。"));

      // 2) 回答を書き始めたが、まだ 1 文も読んでいない実行への発言も、言い足しではなく割り込みにする
      emitRun({ type: "run.started", runId: "run_old2", sessionId: ready.sessionId } as never);
      emitRun({ type: "text.delta", runId: "run_old2", messageId: "m2", delta: "書きかけの古い答え" } as never);
      speech.events!.onTranscript("次の質問", true);
      await vi.waitFor(() => expect(clears()).toBe(2));
      emitRun({ type: "text.delta", runId: "run_old2", messageId: "m2", delta: "の続きです。" } as never);
      emitRun({ type: "run.completed", runId: "run_old2", usage } as never);
      await vi.waitFor(() => expect(speech.synthesizedTexts).toContain("二つ目の新しい答えです。"));

      // 3) 考え中（まだ本文がない）の実行への発言も、言い足しにしない。言い足しは今の返答が書き終わってから会話に入るため、
      //    前の質問への答えが読まれてしまう。止めて新しい実行にする（言い足しにするのは道具の実行中だけ）
      // 前の返答の再生を終わらせ、「再生中だから止めた」ではないことを確かめる
      for (const e of ev) if (e.type === "tts.segment_start") ws.send(JSON.stringify({ type: "tts.playback_finished", segmentId: e.segmentId }));
      await new Promise((r) => setTimeout(r, 50));
      const abortSpy = vi.spyOn(c.bots, "abort");
      emitRun({ type: "run.started", runId: "run_old3", sessionId: ready.sessionId } as never);
      emitRun({ type: "thinking.delta", runId: "run_old3", messageId: "m3", delta: "考え中" } as never);
      speech.events!.onTranscript("三つ目の質問", true);
      await vi.waitFor(() => expect(abortSpy).toHaveBeenCalledWith("kanon"));
      emitRun({ type: "text.delta", runId: "run_old3", messageId: "m3", delta: "考え終わった前の答えです。" } as never);
      emitRun({ type: "run.completed", runId: "run_old3", usage } as never);
      await vi.waitFor(() => expect(speech.synthesizedTexts).toContain("三つ目の新しい答えです。"));
      expect(speech.synthesizedTexts.join("|")).not.toContain("考え終わった");

      expect(speech.synthesizedTexts.join("|")).not.toContain("続き");
      expect(speech.synthesizedTexts.join("|")).not.toContain("書きかけ");

      // 4) 音声アシスタントのアプリは、閉じるときに中断と終了を続けて送る。すぐ切っても実行は止まる
      abortSpy.mockClear();
      emitRun({ type: "run.started", runId: "run_old4", sessionId: ready.sessionId } as never);
      ws.send(JSON.stringify({ type: "input.interrupt" }));
      ws.send(JSON.stringify({ type: "session.stop" }));
      ws.close(1000, "closed");
      await vi.waitFor(() => expect(abortSpy).toHaveBeenCalledWith("kanon"));
      await vi.waitFor(() => expect(c.voice.hasActiveSession()).toBe(false));
    } finally {
      ws.close();
    }
  });
  it("asks approvals by voice during a call: fixed words or the two buttons, own session and chains started in the call only", async () => {
    expect(voiceApprovalAnswer("オッケー")).toBe("approve");
    expect(voiceApprovalAnswer("はい。")).toBe("approve");
    expect(voiceApprovalAnswer("ＯＫ")).toBe("approve");
    expect(voiceApprovalAnswer("承認します")).toBe("approve");
    expect(voiceApprovalAnswer("Yes!")).toBe("approve");
    expect(voiceApprovalAnswer("キャンセルして")).toBe("deny");
    expect(voiceApprovalAnswer("いいえ")).toBe("deny");
    expect(voiceApprovalAnswer("no")).toBe("deny");
    expect(voiceApprovalAnswer("はい、それでお願い")).toBeUndefined();
    expect(voiceApprovalAnswer("承認は後で")).toBeUndefined();
    expect(voiceApprovalDetail({ args: { purpose: "apt のための sudo" }, reasons: ["管理者パスワード"] })).toBe("内容は、apt のための sudo。理由は、管理者パスワード");

    const stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    const speech = new FakeSpeechBackend();
    const c = createContainer(cfg, { stores, authSessions, speech, logger: silent });
    await c.voice.seedLocalIfUnconfigured();
    const app = createApp({
      config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills,
      approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions,
      schedules: c.schedules, notifications: c.notifications, voice: c.voice, hub: c.hub, logger: silent,
      auth: c.auth, version: "test",
    });
    const session = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3_600_000);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${session.token}`, origin: ORIGIN, "content-type": "application/json" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const txt = await res.text();
      return { status: res.status, json: txt ? JSON.parse(txt) : undefined };
    };
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-voice", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 16_000, maxTokens: 1000 });
    await call("POST", "/v1/agents", { id: "chat", name: "Chat", modelId: "faux/faux-1" });
    await call("POST", "/v1/agents", { id: "kanon", name: "花音", modelId: "faux/faux-1", systemPrompt: "花音です。" });
    await call("POST", "/v1/bots", { id: "pc", name: "PC操作マン", modelId: "faux/faux-1" });
    const { token: apiToken } = (await call("POST", "/v1/tokens", { label: "Test" })).json;

    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    attachWebSockets(server, { auth: c.auth, voice: c.voice, logger: silent });
    await new Promise((r) => server!.once("listening", r));
    const port = (server.address() as AddressInfo).port;
    const WsCtor = (globalThis as unknown as { WebSocket: new (url: string, opts?: unknown) => any }).WebSocket;
    faux.setResponses([fauxAssistantMessage("頼みました。")]);

    // 承認の記録は本物を使わず、決めた中身だけを見る
    const decided: Array<{ id: string; decision: string; o: unknown }> = [];
    vi.spyOn(c.approvals, "decide").mockImplementation(async (id, decision, o) => {
      decided.push({ id, decision, o });
      return { ...approval(id, "x", "run_x"), status: decision === "approve" ? "approved" : "denied" };
    });
    const sentIds: string[] = [];
    const realSend = c.bots.send.bind(c.bots);
    vi.spyOn(c.bots, "send").mockImplementation(async (...a) => {
      const r = await realSend(...a);
      sentIds.push(r.inboxId);
      return r;
    });
    // PC操作マンの run_pc は、この通話の発言から始まった連鎖。run_other は関係のない連鎖
    vi.spyOn(c.bots, "chainOfRun").mockImplementation((_bot, runId) => (runId === "run_pc" ? sentIds[0] : runId === "run_other" ? "inb_unrelated" : undefined));

    function approval(id: string, sessionId: string, runId: string, agentId = "kanon") {
      return {
        id, agentId, sessionId, runId, callId: "c1", tool: "desktop_type_admin_password",
        args: { purpose: "apt のための sudo" }, reasons: ["管理者パスワード"], status: "pending" as const,
        remember: { allow: [], deny: [] }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      };
    }

    const ws = new WsCtor(`ws://127.0.0.1:${port}/v1/voice`, { headers: { Authorization: `Bearer ${apiToken}` } });
    try {
      const ev: VoiceServerEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", (e: unknown) => reject(e));
      });
      ws.addEventListener("message", (m: { data: unknown }) => {
        if (typeof m.data === "string") ev.push(JSON.parse(m.data) as VoiceServerEvent);
      });
      ws.send(JSON.stringify({ type: "session.start", target: { kind: "bot", botId: "kanon" }, inputSampleRate: 24_000, handsFree: true }));
      await vi.waitFor(() => expect(ev.some((e) => e.type === "session.ready")).toBe(true));
      const ready = ev.find((e): e is Extract<VoiceServerEvent, { type: "session.ready" }> => e.type === "session.ready")!;
      const publish = (sessionId: string, agentId: string, event: unknown) => c.hub.publish({ sessionId, agentId, event } as Parameters<typeof c.hub.publish>[0]);
      const prompts = () => ev.filter((e): e is Extract<VoiceServerEvent, { type: "approval.prompt" }> => e.type === "approval.prompt");
      const closedIds = () => ev.filter((e): e is Extract<VoiceServerEvent, { type: "approval.closed" }> => e.type === "approval.closed").map((e) => e.approvalId);

      // 1) 通話相手の会話の承認：ハンズフリーでも見送らず、読み上げて決まった言葉で決める
      publish(ready.sessionId, "kanon", { type: "approval.requested", runId: "run_a", approval: approval("apr_1", ready.sessionId, "run_a") });
      await vi.waitFor(() => expect(prompts().map((p) => p.approval.id)).toEqual(["apr_1"]));
      expect(prompts()[0]!.approval).toMatchObject({ agentName: "花音", tool: "desktop_type_admin_password", detail: expect.stringContaining("apt のための sudo") });
      await vi.waitFor(() => expect(speech.synthesizedTexts.join("|")).toContain("承認しますか"));
      speech.events!.onTranscript("はい、それでお願い", true);
      await vi.waitFor(() => expect(speech.synthesizedTexts).toContain("承認か拒否で答えてください。"));
      expect(decided).toEqual([]);
      speech.events!.onTranscript("オッケー", true);
      await vi.waitFor(() => expect(decided).toEqual([{ id: "apr_1", decision: "approve", o: { note: "音声通話で答えました" } }]));
      await vi.waitFor(() => expect(closedIds()).toEqual(["apr_1"]));
      await vi.waitFor(() => expect(speech.synthesizedTexts).toContain("承認しました。"));

      // 2) この通話で頼んだことから始まった、ほかの Bot の承認も聞く。関係のない連鎖の承認は聞かない
      speech.events!.onTranscript("PC操作マンにアップデートを頼んで", true);
      await vi.waitFor(() => expect(sentIds.length).toBe(1));
      publish("ses_other", "pc", { type: "approval.requested", runId: "run_other", approval: approval("apr_other", "ses_other", "run_other", "pc") });
      publish("ses_pc", "pc", { type: "approval.requested", runId: "run_pc", approval: approval("apr_2", "ses_pc", "run_pc", "pc") });
      await vi.waitFor(() => expect(prompts().map((p) => p.approval.id)).toEqual(["apr_1", "apr_2"]));
      expect(prompts()[1]!.approval.agentName).toBe("PC操作マン");
      await vi.waitFor(() => expect(speech.synthesizedTexts.join("|")).toContain("PC操作マンが、"));
      // 画面のボタンで拒否する（登録の候補は選べない）
      ws.send(JSON.stringify({ type: "approval.decide", approvalId: "apr_2", decision: "deny" }));
      await vi.waitFor(() => expect(decided.at(-1)).toEqual({ id: "apr_2", decision: "deny", o: {} }));
      await vi.waitFor(() => expect(closedIds()).toEqual(["apr_1", "apr_2"]));

      // 3) 画面のカードで先に決まったら、聞くのをやめて閉じる
      publish(ready.sessionId, "kanon", { type: "approval.requested", runId: "run_b", approval: approval("apr_3", ready.sessionId, "run_b") });
      await vi.waitFor(() => expect(prompts().map((p) => p.approval.id)).toContain("apr_3"));
      publish(ready.sessionId, "kanon", { type: "approval.resolved", runId: "run_b", approval: { ...approval("apr_3", ready.sessionId, "run_b"), status: "approved" } });
      await vi.waitFor(() => expect(closedIds()).toEqual(["apr_1", "apr_2", "apr_3"]));
      expect(decided.map((d) => d.id)).toEqual(["apr_1", "apr_2"]);
      expect(prompts().map((p) => p.approval.id)).not.toContain("apr_other");

      ws.send(JSON.stringify({ type: "session.stop" }));
      await vi.waitFor(() => expect(c.voice.hasActiveSession()).toBe(false));
    } finally {
      ws.close();
    }
  });
});
