import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, registerFauxProvider, type Context, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { AsyncQueue, type AgentEngine, type RunRequest } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createApp } from "../src/app.js";
import { createContainer } from "../src/container.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const cfg: ServerConfig = {
  host: "127.0.0.1",
  port: 0,
  dataDir: "/nonexistent",
  dbPath: ":memory:",
  logLevel: "error",
  secretKey: Buffer.alloc(32),
  publicUrls: [ORIGIN],
  oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
  webDir: "/nonexistent",
  localProviders: [],
};

function setup(engine?: AgentEngine) {
  const authSessions = new MemoryAuthSessionStore();
  const c = createContainer(cfg, { stores: createMemoryStores(), authSessions, logger: silent, ...(engine ? { engine } : {}) });
  const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
  const login = authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { cookie: `${SESSION_COOKIE}=${(await login).token}`, origin: ORIGIN, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await res.text();
    return { status: res.status, json: (t ? JSON.parse(t) : undefined) as any };
  };
  return { c, call };
}

async function configure(call: ReturnType<typeof setup>["call"], kind = "faux-cmp") {
  expect((await call("POST", "/v1/providers", { id: "faux", kind, baseUrl: "http://faux.invalid" })).status).toBe(201);
  expect((await call("POST", "/v1/models", { providerId: "faux", modelId: "m", contextWindow: 10_000, maxTokens: 1_000 })).status).toBe(201);
  expect((await call("POST", "/v1/agents", { id: "chat", name: "Chat", modelId: "faux/m" })).status).toBe(201);
  expect((await call("POST", "/v1/agents", { id: "alice", name: "Alice", modelId: "faux/m" })).status).toBe(201);
}

const text = (m: Context["messages"][number]) =>
  typeof m.content === "string" ? m.content : m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");

describe("chat compaction", () => {
  let faux: FauxProviderRegistration;
  beforeEach(() => {
    faux = registerFauxProvider({ api: "faux-cmp", provider: "faux", models: [{ id: "m" }], tokensPerSecond: 1_000_000 });
  });
  afterEach(() => faux.unregister());

  it("passes everything while it fits, summarizes on the same conversation when it would not, and keeps the summary", async () => {
    const { call } = setup();
    await configure(call);
    // 偽のモデルは 4 文字を 1 トークンと数えるので、見積もりと揃うよう ASCII で埋める
    const long = (c: string) => c.repeat(10_000);
    const seen: Context[] = [];
    faux.setResponses([
      (ctx) => {
        seen.push(ctx);
        return fauxAssistantMessage("一つ目");
      },
      // 2 回目の発言で入らなくなる → 今の会話の末尾に指示を足して要約を頼む
      (ctx) => {
        seen.push(ctx);
        return fauxAssistantMessage("<summary>\nあ を 2500 字送られた\n</summary>");
      },
      (ctx) => {
        seen.push(ctx);
        return fauxAssistantMessage("二つ目");
      },
      (ctx) => {
        seen.push(ctx);
        return fauxAssistantMessage("三つ目");
      },
    ]);

    const sid = (await call("POST", "/v1/sessions", {})).json.id;
    expect((await call("POST", `/v1/sessions/${sid}/messages`, { text: long("a") })).json.status).toBe("completed");
    expect((await call("GET", `/v1/sessions/${sid}`)).json.context).toBeUndefined();

    const r2 = await call("POST", `/v1/sessions/${sid}/messages`, { text: long("b") });
    expect(r2.json.status).toBe("completed");

    // 要約の依頼：先頭側は普段の返信とまったく同じ（キャッシュが効く）
    const [first, ask, after] = [seen[0]!, seen[1]!, seen[2]!];
    expect(ask.systemPrompt).toBe(first.systemPrompt);
    expect(ask.tools).toEqual(first.tools);
    expect(ask.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "user"]);
    expect(text(ask.messages[0]!)).toBe(text(first.messages[0]!));
    expect(text(ask.messages.at(-1)!)).toContain("<compaction-request>");

    // 要約の後：要約 + 残した部分
    expect(text(after.messages[0]!)).toContain("<summary>");
    expect(text(after.messages[0]!)).toContain("あ を 2500 字送られた");
    expect(after.messages.slice(1).map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(text(after.messages.at(-1)!)).toContain("bbb");

    // 境目と要約はセッションに残り、DB の会話は消えない
    const s = (await call("GET", `/v1/sessions/${sid}`)).json;
    expect(s.context.summary).toBe("あ を 2500 字送られた");
    const msgs = (await call("GET", `/v1/sessions/${sid}/messages`)).json;
    expect(msgs.map((m: any) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(s.context.startMessageId).toBe(msgs[1].id);

    // 次の発言では要約し直さず、同じ要約から始まる
    expect((await call("POST", `/v1/sessions/${sid}/messages`, { text: "短い" })).json.messages[0].parts[0].text).toBe("三つ目");
    const next = seen[3]!;
    expect(text(next.messages[0]!)).toBe(text(after.messages[0]!));
    expect(next.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
  });

  it("falls back to dropping old tool results when the summary fails, without saving a boundary", async () => {
    const { call } = setup();
    await configure(call);
    faux.setResponses([
      fauxAssistantMessage("一つ目"),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }),
      fauxAssistantMessage("二つ目"),
    ]);
    const sid = (await call("POST", `/v1/sessions`, {})).json.id;
    await call("POST", `/v1/sessions/${sid}/messages`, { text: "a".repeat(10_000) });
    const r = await call("POST", `/v1/sessions/${sid}/messages`, { text: "b".repeat(10_000) });
    expect(r.json.status).toBe("completed");
    expect(r.json.messages.at(-1).parts[0].text).toBe("二つ目");
    expect((await call("GET", `/v1/sessions/${sid}`)).json.context).toBeUndefined();
  });

  it("asks for compaction only for chat, never for Bot Chat", async () => {
    const calls: RunRequest[] = [];
    const engine: AgentEngine = {
      id: "spy",
      start(req) {
        calls.push(req);
        const q = new AsyncQueue<any>();
        q.close();
        const msg = { id: `msg-${calls.length}`, sessionId: req.sessionId, role: "assistant" as const, parts: [{ type: "text" as const, text: "ok" }], meta: { runId: req.runId, stopReason: "stop" }, createdAt: new Date().toISOString() };
        return { events: q, abort() {}, done: Promise.resolve({ messages: [msg], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0 } }) };
      },
    };
    const { call } = setup(engine);
    await configure(call);
    const sid = (await call("POST", "/v1/sessions", {})).json.id;
    await call("POST", `/v1/sessions/${sid}/messages`, { text: "hi" });
    await call("POST", "/v1/bots/alice/chat/messages", { text: "hi" });
    await new Promise((r) => setTimeout(r, 50));
    const chat = calls.find((r) => r.spec.agentId === "chat")!;
    const bot = calls.find((r) => r.spec.agentId === "alice")!;
    expect(chat.compaction).toMatchObject({ window: 10_000, since: 0 });
    expect(chat.compaction!.inputMessageId).toMatch(/^msg/);
    expect(bot.compaction).toBeUndefined();
  });
});
