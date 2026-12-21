import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import type { AgentEngine, RunRequest, Stores, ToolDriver } from "@karakuri/core";
import { AsyncQueue } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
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

function setup(stores: Stores, extra: { engine?: AgentEngine; toolDrivers?: ToolDriver[] } = {}) {
  const authSessions = new MemoryAuthSessionStore();
  const c = createContainer(cfg, { stores, authSessions, logger: silent, ...extra });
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
    logger: silent,
    auth: c.auth,
    version: "test",
  });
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

/** 呼び出された RunRequest をそのまま記録するテスト用エンジン */
function spyEngine(onStart?: (req: RunRequest) => Promise<void> | void) {
  const calls: RunRequest[] = [];
  const engine: AgentEngine = {
    id: "spy",
    start(req) {
      calls.push(req);
      const q = new AsyncQueue<any>();
      const done = (async () => {
        await onStart?.(req);
        const msg = {
          id: `msg-${calls.length}`,
          sessionId: req.sessionId,
          role: "assistant" as const,
          parts: [{ type: "text" as const, text: `ok:${req.spec.model.id}:${req.spec.thinkingLevel}` }],
          meta: {
            runId: req.runId,
            modelId: req.spec.model.id,
            ...(req.spec.thinkingLevel !== "off" ? { thinkingLevel: req.spec.thinkingLevel } : {}),
            stopReason: "stop",
          },
          createdAt: new Date().toISOString(),
        };
        q.push({ type: "message.completed", runId: req.runId, message: msg });
        q.close();
        return { messages: [msg], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, costUsd: 0 } };
      })();
      return { events: q, abort() {}, done };
    },
  };
  return { engine, calls };
}

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("model override (%s)", (_name, makeStores) => {
  let faux: FauxProviderRegistration;

  afterEach(() => faux?.unregister());

  async function seedModels(call: ReturnType<typeof setup>["call"]) {
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-ov", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", {
      providerId: "faux",
      modelId: "base",
      contextWindow: 100_000,
      maxTokens: 16_000,
      reasoning: true,
      input: ["text", "image"],
    });
    await call("POST", "/v1/models", {
      providerId: "faux",
      modelId: "toggle-only",
      contextWindow: 100_000,
      maxTokens: 4_000,
      reasoning: true,
      thinking: { control: "toggle" },
      input: ["text"],
    });
    await call("POST", "/v1/models", {
      providerId: "faux",
      modelId: "plain",
      contextWindow: 100_000,
      maxTokens: 2_000,
      reasoning: false,
      input: ["text"],
    });
    await call("POST", "/v1/models", {
      providerId: "faux",
      modelId: "narrow",
      contextWindow: 400,
      maxTokens: 200,
      reasoning: false,
      input: ["text"],
    });
    await call("POST", "/v1/agents", {
      id: "chat",
      name: "Chat",
      modelId: "faux/base",
      thinkingLevel: "low",
      params: { maxTokens: 12_000 },
    });
    await call("POST", "/v1/agents", {
      id: "alice",
      name: "Alice",
      modelId: "faux/base",
      thinkingLevel: "low",
    });
  }

  it("persists override per chat session, keeps new sessions on default, and does not bump updatedAt on override-only PATCH", async () => {
    const spy = spyEngine();
    const { call } = setup(makeStores(), { engine: spy.engine });
    await seedModels(call);

    // 1. 新規セッション（override なし）→ 既定モデル
    const sDefault = (await call("POST", "/v1/sessions", {})).json;
    expect(sDefault.override).toBeUndefined();
    const r0 = await call("POST", `/v1/sessions/${sDefault.id}/messages`, { text: "hello" });
    expect(r0.status).toBe(200);
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/base");
    expect(spy.calls.at(-1)!.spec.thinkingLevel).toBe("low");

    // 2. 作成時に override 指定 → 永続化・利用
    const s1 = (await call("POST", "/v1/sessions", { override: { modelId: "faux/toggle-only", thinkingLevel: "medium" } })).json;
    expect(s1.override).toEqual({ modelId: "faux/toggle-only", thinkingLevel: "medium" });
    const r1 = await call("POST", `/v1/sessions/${s1.id}/messages`, { text: "hi" });
    expect(r1.status).toBe(200);
    // toggle モデルでは medium → high に丸められ、maxTokens は 4_000 にクランプされる
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/toggle-only");
    expect(spy.calls.at(-1)!.spec.thinkingLevel).toBe("high");
    expect(spy.calls.at(-1)!.spec.params.maxTokens).toBe(4_000);
    expect(r1.json.messages[0].meta.thinkingLevel).toBe("high");

    // 3. override のみの PATCH では updatedAt が変わらず、次の送信に反映される
    const beforePatch = (await call("GET", `/v1/sessions/${s1.id}`)).json;
    await new Promise((r) => setTimeout(r, 15));
    const patched = await call("PATCH", `/v1/sessions/${s1.id}`, { override: { modelId: "faux/plain", thinkingLevel: "high" } });
    expect(patched.status).toBe(200);
    expect(patched.json.updatedAt).toBe(beforePatch.updatedAt);
    expect(patched.json.override).toEqual({ modelId: "faux/plain", thinkingLevel: "high" });

    const r2 = await call("POST", `/v1/sessions/${s1.id}/messages`, { text: "next" });
    expect(r2.status).toBe(200);
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/plain");
    expect(spy.calls.at(-1)!.spec.thinkingLevel).toBe("off");
    expect(spy.calls.at(-1)!.spec.params.maxTokens).toBe(2_000);

    // 4. thinkingLevel 単独上書きと空オブジェクト {} の正規化・null でのリセット
    const onlyThinking = await call("PATCH", `/v1/sessions/${s1.id}`, { override: { thinkingLevel: "high" } });
    expect(onlyThinking.status).toBe(200);
    expect(onlyThinking.json.override).toEqual({ thinkingLevel: "high" });
    const rThinking = await call("POST", `/v1/sessions/${s1.id}/messages`, { text: "think high" });
    expect(rThinking.status).toBe(200);
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/base");
    expect(spy.calls.at(-1)!.spec.thinkingLevel).toBe("high");

    const emptyCleared = await call("PATCH", `/v1/sessions/${s1.id}`, { override: {} });
    expect(emptyCleared.status).toBe(200);
    expect(emptyCleared.json.override).toBeUndefined();

    await call("PATCH", `/v1/sessions/${s1.id}`, { override: { modelId: "faux/plain" } });
    const cleared = await call("PATCH", `/v1/sessions/${s1.id}`, { override: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json.override).toBeUndefined();
    const r3 = await call("POST", `/v1/sessions/${s1.id}/messages`, { text: "back" });
    expect(r3.status).toBe(200);
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/base");
    expect(spy.calls.at(-1)!.spec.thinkingLevel).toBe("low");

    // 5. 存在しないモデル指定は 404
    expect((await call("POST", "/v1/sessions", { override: { modelId: "faux/missing" } })).status).toBe(404);
    expect((await call("PATCH", `/v1/sessions/${s1.id}`, { override: { modelId: "faux/missing" } })).status).toBe(404);
  });

  it("marks a chat session as nsfw and back without bumping updatedAt", async () => {
    const { call } = setup(makeStores());
    await seedModels(call);
    const s = (await call("POST", "/v1/sessions", {})).json;
    await new Promise((r) => setTimeout(r, 15));

    const marked = await call("PATCH", `/v1/sessions/${s.id}`, { nsfw: true });
    expect(marked.status).toBe(200);
    expect(marked.json.nsfw).toBe(true);
    expect(marked.json.updatedAt).toBe(s.updatedAt);
    expect((await call("GET", "/v1/sessions")).json.find((x: { id: string }) => x.id === s.id).nsfw).toBe(true);

    const unmarked = await call("PATCH", `/v1/sessions/${s.id}`, { nsfw: false });
    expect(unmarked.json.nsfw).toBeUndefined();
    expect((await call("PATCH", `/v1/sessions/${s.id}`, { nsfw: "yes" })).status).toBe(400);
  });

  it("falls back to agent default (and drops stale thinkingLevel) when session override model was deleted", async () => {
    const spy = spyEngine();
    const { call } = setup(makeStores(), { engine: spy.engine });
    await seedModels(call);

    const s = (await call("POST", "/v1/sessions", { override: { modelId: "faux/toggle-only", thinkingLevel: "high" } })).json;
    expect((await call("DELETE", "/v1/models/faux/toggle-only")).status).toBe(204);

    const r = await call("POST", `/v1/sessions/${s.id}/messages`, { text: "after delete" });
    expect(r.status).toBe(200);
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/base");
    // 削除済みモデル前提だった high は引き継がず、エージェント既定の low になる
    expect(spy.calls.at(-1)!.spec.thinkingLevel).toBe("low");
  });

  it("rejects images on non-vision overridden models for both chat and bot", async () => {
    const spy = spyEngine();
    const { call } = setup(makeStores(), { engine: spy.engine });
    await seedModels(call);

    const img = [{ mimeType: "image/png", data: "iVBORw0KGgo=" }];
    const s = (await call("POST", "/v1/sessions", { override: { modelId: "faux/plain" } })).json;
    expect((await call("POST", `/v1/sessions/${s.id}/messages`, { text: "see", images: img })).status).toBe(400);
    expect(spy.calls).toHaveLength(0);

    // Bot チャットでも同期的に 400
    expect((await call("POST", "/v1/bots/alice/chat/messages", { text: "see", images: img, override: { modelId: "faux/plain" } })).status).toBe(400);
    expect(spy.calls).toHaveLength(0);
  });

  it("applies bot override per message, validates model synchronously, and queues instead of steering when override differs", async () => {
    faux = registerFauxProvider({
      api: "faux-ov",
      provider: "faux",
      models: [{ id: "base" }, { id: "toggle-only" }, { id: "plain" }, { id: "narrow" }],
      tokensPerSecond: 100000,
    });
    const { c, call } = setup(makeStores());
    await seedModels(call);

    const idle = () =>
      vi.waitFor(async () => {
        expect(await c.stores.inbox.listOpen()).toEqual([]);
        expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
      });

    // 存在しないモデル指定は 202 ではなく同期的に 404
    expect((await call("POST", "/v1/bots/alice/chat/messages", { text: "x", override: { modelId: "faux/nope" } })).status).toBe(404);

    // 1. 1 回だけ override で送信 → 次の通常送信は既定モデルに戻る
    faux.setResponses([fauxAssistantMessage("from toggle"), fauxAssistantMessage("from base")]);
    const r1 = await call("POST", "/v1/bots/alice/chat/messages", { text: "one", override: { modelId: "faux/toggle-only", thinkingLevel: "medium" } });
    expect(r1.status).toBe(202);
    await idle();
    const r2 = await call("POST", "/v1/bots/alice/chat/messages", { text: "two" });
    expect(r2.status).toBe(202);
    await idle();
    const msgs = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages.filter((m: any) => m.role === "assistant");
    expect(msgs.map((m: any) => [m.meta.modelId, m.meta.thinkingLevel])).toEqual([
      ["faux/toggle-only", "high"],
      ["faux/base", "low"],
    ]);

    // 2. 実行中：実効設定が同じ（medium と high は toggle でどちらも high）なら steering、
    //    異なる override は queued、さらにその後に元の override で送っても先行 queued を追い越さない
    let releaseFirst!: () => void;
    const firstHold = new Promise<void>((r) => (releaseFirst = r));
    let enteredFirst!: () => void;
    const firstEntered = new Promise<void>((r) => (enteredFirst = r));

    faux.setResponses([
      async () => {
        enteredFirst();
        await firstHold;
        return fauxAssistantMessage("turn1");
      },
      fauxAssistantMessage("turn1-after-steer"),
      fauxAssistantMessage("turn2-plain"),
      fauxAssistantMessage("turn3-toggle-after-plain"),
    ]);

    const first = await call("POST", "/v1/bots/alice/chat/messages", { text: "start", override: { modelId: "faux/toggle-only", thinkingLevel: "medium" } });
    expect(first.json.status).toBe("started");
    await firstEntered;

    const same = await call("POST", "/v1/bots/alice/chat/messages", { text: "same-effective", override: { modelId: "faux/toggle-only", thinkingLevel: "high" } });
    expect(same.json.status).toBe("steering");

    const diff = await call("POST", "/v1/bots/alice/chat/messages", { text: "diff-override", override: { modelId: "faux/plain" } });
    expect(diff.json.status).toBe("queued");

    // 同じ override に戻しても、先行の diff-override が queued なので追い越さず queued になる
    const afterDiff = await call("POST", "/v1/bots/alice/chat/messages", { text: "after-diff", override: { modelId: "faux/toggle-only", thinkingLevel: "high" } });
    expect(afterDiff.json.status).toBe("queued");

    releaseFirst();
    await idle();

    const allMsgs = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages;
    const userTexts = allMsgs.filter((m: any) => m.role === "user").map((m: any) => m.parts[0].text);
    // diff-override より後に after-diff が処理されていること
    expect(userTexts.indexOf("diff-override")).toBeLessThan(userTexts.indexOf("after-diff"));
    const after = allMsgs.filter((m: any) => m.role === "assistant");
    expect(after.slice(-2).map((m: any) => [m.meta.modelId, m.meta.thinkingLevel])).toEqual([
      ["faux/plain", undefined],
      ["faux/toggle-only", "high"],
    ]);
  });

  it("falls back to bot default without losing queued user message if override model is deleted while queued", async () => {
    let releaseFirst!: () => void;
    const firstHold = new Promise<void>((r) => (releaseFirst = r));
    let enteredFirst!: () => void;
    const firstEntered = new Promise<void>((r) => (enteredFirst = r));
    let count = 0;
    const spy = spyEngine(async () => {
      if (++count === 1) {
        enteredFirst();
        await firstHold;
      }
    });
    const { c, call } = setup(makeStores(), { engine: spy.engine });
    await seedModels(call);

    const idle = () =>
      vi.waitFor(async () => {
        expect(await c.stores.inbox.listOpen()).toEqual([]);
        expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
      });

    await call("POST", "/v1/bots/alice/chat/messages", { text: "first" });
    await firstEntered;

    const queued = await call("POST", "/v1/bots/alice/chat/messages", { text: "keep me", override: { modelId: "faux/toggle-only", thinkingLevel: "high" } });
    expect(queued.status).toBe(202);
    expect(queued.json.status).toBe("queued");

    // 待機中にモデルを削除
    expect((await call("DELETE", "/v1/models/faux/toggle-only")).status).toBe(204);

    releaseFirst();
    await idle();

    // 既定モデルへフォールバックして本文を失わずに実行完了する
    expect(spy.calls).toHaveLength(2);
    expect(spy.calls[1]!.spec.model.id).toBe("faux/base");
    expect(spy.calls[1]!.spec.thinkingLevel).toBe("low");
    const msgs = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages;
    expect(msgs.some((m: any) => m.role === "user" && m.parts[0].text === "keep me")).toBe(true);
  });

  it("steers approval card questions into an active overridden bot run without losing them to the queue", async () => {
    faux = registerFauxProvider({
      api: "faux-ov",
      provider: "faux",
      models: [{ id: "base" }, { id: "toggle-only" }, { id: "plain" }, { id: "narrow" }],
      tokensPerSecond: 100000,
    });
    const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: "done" }] }));
    const driver: ToolDriver = {
      kind: "svc",
      label: "svc",
      description: "",
      multiple: false,
      fields: [],
      parseConfig: (x) => x,
      discover: async () => [{ name: "act", description: "act", inputSchema: { type: "object" }, defaultAction: "ask" }],
      execute,
    };
    const { c, call } = setup(makeStores(), { toolDrivers: [driver] });
    await seedModels(call);
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "svc", name: "svc" });
    await call("POST", "/v1/tool-providers/svc/refresh");
    await call("PUT", "/v1/bots/alice", { name: "Alice", modelId: "faux/base", thinkingLevel: "low", tools: [{ providerId: "svc", include: ["act"] }] });

    const replies = [
      fauxAssistantMessage([fauxToolCall("act", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("質問に答えます"),
    ];
    faux.setResponses(
      Array.from({ length: 10 }, () => (ctx: any) =>
        ctx.systemPrompt?.includes("説明する係")
          ? fauxAssistantMessage(JSON.stringify({ purpose: "p", effect: "e" }))
          : (replies.shift() ?? fauxAssistantMessage("done")),
      ),
    );

    const sent = await call("POST", "/v1/bots/alice/chat/messages", { text: "やって", override: { modelId: "faux/toggle-only", thinkingLevel: "high" } });
    expect(sent.status).toBe(202);

    const approval = await vi.waitFor(async () => {
      const list = (await call("GET", "/v1/approvals")).json as any[];
      expect(list).toHaveLength(1);
      return list[0];
    });

    const q = await call("POST", `/v1/approvals/${approval.id}`, { decision: "question", text: "何をするの？" });
    expect(q.status).toBe(200);
    expect(q.json.status).toBe("questioned");

    await vi.waitFor(async () => {
      expect(await c.stores.inbox.listOpen()).toEqual([]);
      expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
    });

    expect(execute).not.toHaveBeenCalled();
    const msgs = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages;
    const reply = msgs.at(-1);
    expect(reply.role).toBe("assistant");
    expect(reply.parts[0].text).toBe("質問に答えます");
    // 実行中のオーバーライド（faux/toggle-only）のまま同じ run で回答している
    expect(reply.meta.modelId).toBe("faux/toggle-only");
    expect(reply.meta.runId).toBe(sent.json.runId);
  });

  it("slices history in-memory without modifying persistent session.context when bot temporarily switches to a narrow model", async () => {
    const spy = spyEngine();
    const { c, call } = setup(makeStores(), { engine: spy.engine });
    await seedModels(call);

    const idle = () =>
      vi.waitFor(async () => {
        expect(await c.stores.inbox.listOpen()).toEqual([]);
        expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
      });

    // 既定の 100k モデルで数往復して、narrow(400 tok) を超える履歴を作る
    for (let i = 0; i < 4; i++) {
      await call("POST", "/v1/bots/alice/chat/messages", { text: `message-${i}: ${"あ".repeat(120)}` });
      await idle();
    }
    const beforeChat = (await call("GET", "/v1/bots/alice/chat")).json;
    expect(beforeChat.context).toBeUndefined();
    const fullCount = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages.length;
    expect(fullCount).toBe(8);

    // 一時的に narrow(400 tok) へ切り替えて送信
    await call("POST", "/v1/bots/alice/chat/messages", { text: "short check", override: { modelId: "faux/narrow" } });
    await idle();

    // narrow に渡った履歴はインメモリで切り詰められているが、DB の session.context は破壊されていない
    const narrowCall = spy.calls.at(-1)!;
    expect(narrowCall.spec.model.id).toBe("faux/narrow");
    expect(narrowCall.history.length).toBeLessThan(fullCount);

    const afterChat = (await call("GET", "/v1/bots/alice/chat")).json;
    expect(afterChat.context).toBeUndefined();

    // 既定モデルへ戻すと全履歴がそのまま見える
    await call("POST", "/v1/bots/alice/chat/messages", { text: "back to base" });
    await idle();
    expect(spy.calls.at(-1)!.spec.model.id).toBe("faux/base");
    expect(spy.calls.at(-1)!.history.length).toBe(fullCount + 2);
  });

  it("drops even a single oversized exchange to empty history when narrow model window cannot fit it", async () => {
    const spy = spyEngine();
    const { c, call } = setup(makeStores(), { engine: spy.engine });
    await seedModels(call);

    const idle = () =>
      vi.waitFor(async () => {
        expect(await c.stores.inbox.listOpen()).toEqual([]);
        expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
      });

    // 1 やりとりだけで narrow(window 400, maxTokens 200) を確実に超える履歴を作る
    await call("POST", "/v1/bots/alice/chat/messages", { text: `huge: ${"あ".repeat(300)}` });
    await idle();

    await call("POST", "/v1/bots/alice/chat/messages", { text: "tiny", override: { modelId: "faux/narrow" } });
    await idle();

    const narrowCall = spy.calls.at(-1)!;
    expect(narrowCall.spec.model.id).toBe("faux/narrow");
    expect(narrowCall.history).toEqual([]);
    // 永続コンテキストは触られていない
    expect((await call("GET", "/v1/bots/alice/chat")).json.context).toBeUndefined();
  });
});
