import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { encodeMonoWav } from "../../../packages/client/src/focusVoice.js";
import type { VoiceProviderAdapter } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { MemoryApiTokenStore } from "../src/auth/tokens.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";
import { inspectFocusWav } from "../src/focus-voices.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const tone = (seconds: number, rate = 16_000, amp = 0.3) => encodeMonoWav(Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin(i / 10)), rate);

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "karakuri-focus-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("inspectFocusWav", () => {
  it("accepts what speech.cpp takes and refuses what would stop it from starting", () => {
    expect(inspectFocusWav(tone(0.5))).toBe(0.5);
    expect(inspectFocusWav(tone(60))).toBe(60);
    expect(() => inspectFocusWav(tone(0.4))).toThrow("0.5〜60 秒");
    expect(() => inspectFocusWav(tone(60.1))).toThrow("0.5〜60 秒");
    expect(() => inspectFocusWav(tone(2, 16_000, 0))).toThrow("声が入っていません");
    expect(() => inspectFocusWav(new Uint8Array(100))).toThrow("WAV ファイルではありません");
    expect(() => inspectFocusWav(tone(2).subarray(0, 5_000))).toThrow("壊れています");
    const stereo = tone(2);
    stereo[22] = 2;
    expect(() => inspectFocusWav(stereo)).toThrow("モノラル");
  });
});

describe("focus voices API", () => {
  async function setup(opts: { restart?: boolean } = {}) {
    const dataDir = tmp();
    const dir = join(dataDir, "focus-voices");
    const cfg: ServerConfig = {
      host: "127.0.0.1", port: 0, dataDir, dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32, 7), publicUrls: [ORIGIN],
      oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3_600_000, allowInsecure: true },
      webDir: "/nonexistent", localProviders: [],
    };
    let loaded = ["manual"];
    const speech: VoiceProviderAdapter = {
      kind: "speech.cpp",
      openTranscription: () => Promise.reject(new Error("unused")),
      async probe(p) {
        return {
          connected: true,
          models: [{ id: `${p.id}/haas`, providerId: p.id, modelId: "haas", name: "Haas", task: "asr", source: "remote", options: ["voice"], voices: loaded }],
          capabilities: { serverVad: true, transcriptMode: true, focusVoice: true, voiceCaption: false, instructions: false, speed: false, keywords: true },
        };
      },
    };
    const authSessions = new MemoryAuthSessionStore();
    const session = await authSessions.create({ sub: "u1", email: "me@example.com", name: "Me" }, 3_600_000);
    const container = createContainer(cfg, {
      stores: createMemoryStores(), authSessions, apiTokens: new MemoryApiTokenStore(), logger: silent, voiceAdapters: [speech],
      ...(opts.restart === false
        ? {}
        : { restartSpeech: async () => { loaded = ["manual", ...readdirSync(dir).filter((f) => f.endsWith(".wav")).map((f) => f.slice(0, -4))]; } }),
    });
    const app = createApp({ ...container, version: "test" });
    const req = (path: string, init?: RequestInit) =>
      app.request(`${ORIGIN}${path}`, { ...init, headers: { cookie: `${SESSION_COOKIE}=${session.token}`, origin: ORIGIN, ...(init?.headers ?? {}) } });
    const add = (name: string, wav: Uint8Array<ArrayBuffer>) => {
      const form = new FormData();
      form.set("name", name);
      form.set("file", new File([wav], "voice.wav"));
      return req("/v1/voice/focus-voices", { method: "POST", body: form });
    };
    const put = (b: unknown) => req("/v1/voice/config", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    const state = async () => (await (await req("/v1/voice/focus-voices")).json()) as any;
    return { req, add, put, state, dir, container };
  }

  it("registers a voice, applies it by restarting speech.cpp, and clears the choice when it is deleted", async () => {
    const { req, add, put, state, dir } = await setup();
    expect(await state()).toEqual({ voices: [], otherVoices: ["manual"], connected: true, restartRequired: false, canRestart: true });

    const wav = tone(3);
    const res = await add("わたし", wav);
    expect(res.status).toBe(201);
    const v = (await res.json()) as any;
    expect(v).toMatchObject({ name: "わたし", durationSeconds: 3 });
    expect(existsSync(join(dir, `${v.id}.wav`))).toBe(true);
    expect((await add("わたし", wav)).status).toBe(409);
    expect((await add("短い", tone(0.1))).status).toBe(400);
    expect(await state()).toMatchObject({ voices: [{ id: v.id, loaded: false }], restartRequired: true });

    const audio = await req(`/v1/voice/focus-voices/${v.id}/audio`);
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(wav);

    const restarted = await req("/v1/voice/focus-voices/restart", { method: "POST" });
    expect(await restarted.json()).toMatchObject({ voices: [{ id: v.id, loaded: true }], restartRequired: false });

    await put({ asr: { focusVoice: v.id, silenceDurationMs: 700 } });
    expect((await req(`/v1/voice/focus-voices/${v.id}`, { method: "DELETE" })).status).toBe(204);
    const settings = (await (await req("/v1/settings")).json()) as any;
    expect(settings.voice.asr.focusVoice).toBeUndefined();
    expect(settings.voice.asr.silenceDurationMs).toBe(700);
    expect(existsSync(join(dir, `${v.id}.wav`))).toBe(false);
    // 消した声も、再起動するまでは speech.cpp に残っている
    expect((await state()).restartRequired).toBe(true);
    expect((await req("/v1/voice/focus-voices/..%2Fmaster/audio")).status).toBe(404);
  });

  it("does not restart during a call or when no job is configured", async () => {
    const a = await setup();
    a.container.voice.hasActiveSession = () => true;
    expect((await a.req("/v1/voice/focus-voices/restart", { method: "POST" })).status).toBe(409);
    const b = await setup({ restart: false });
    expect((await b.state()).canRestart).toBe(false);
    expect((await b.req("/v1/voice/focus-voices/restart", { method: "POST" })).status).toBe(400);
  });

  it("clears a voice setting sent as null and keeps the ones left out", async () => {
    const { put } = await setup();
    await put({ asr: { focusVoice: "manual", customKeywords: ["渋谷"] }, tts: { voice: "yamato", voiceCaption: "明るい声" } });
    const res = (await (await put({ asr: { focusVoice: null }, tts: { speed: 1.2, voiceCaption: null } })).json()) as any;
    expect(res.asr.focusVoice).toBeUndefined();
    expect(res.asr.customKeywords).toEqual(["渋谷"]);
    expect(res.tts).toMatchObject({ voice: "yamato", speed: 1.2 });
    expect(res.tts.voiceCaption).toBeUndefined();
  });
});

describe("scripts/speech-serve.sh", () => {
  const script = fileURLToPath(new URL("../../../scripts/speech-serve.sh", import.meta.url));
  const run = (dataDir: string) =>
    execFileSync("/bin/bash", [script, "/usr/bin/printf", "%s\n", "serve", "a model"], { env: { KARAKURI_DATA_DIR: dataDir }, encoding: "utf8" }).trim().split("\n");

  it("adds every registered voice, and starts the same command when there is none", () => {
    const dataDir = join(tmp(), "with space");
    mkdirSync(join(dataDir, "focus-voices"), { recursive: true });
    expect(run(dataDir)).toEqual(["serve", "a model"]);
    for (const f of ["krk-1.wav", "krk-2.wav", "krk-3.wav.tmp", "voices.json"]) writeFileSync(join(dataDir, "focus-voices", f), "");
    expect(run(dataDir)).toEqual(["serve", "a model", "--add-voice", `krk-1=${dataDir}/focus-voices/krk-1.wav`, "--add-voice", `krk-2=${dataDir}/focus-voices/krk-2.wav`]);
  });
});
