import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { checkValues, safeUrl, type ModelRequest, type QuestionField, type QuestionRequest, type ToolDriver } from "@karakuri/core";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const SECRET = "ひみつの住所";
const cfg: ServerConfig = {
  host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
  oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
  webDir: "/nonexistent", localProviders: [],
};
const FORM: QuestionRequest = { type: "form", message: "どこ？", fields: [{ name: "to", label: "宛先", required: true, type: "text" }] };
const ASK: ModelRequest = { system: "短く", messages: [{ role: "user", text: "要約して" }], maxTokens: 99_999 };

describe("question fields", () => {
  const base = { name: "a", label: "A", required: false };
  it("checks every kind and drops what was not asked", () => {
    const opts = { options: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] };
    const ok = (f: QuestionField, v: unknown) => expect(checkValues([f], { a: v, other: 1 })).toEqual(v === "" ? {} : { a: v });
    const ng = (f: QuestionField, v: unknown) => expect(() => checkValues([f], { a: v })).toThrow("「A」");
    ok({ ...base, type: "text", format: "email" }, "a@b.c");
    ok({ ...base, type: "text" }, "");
    ok({ ...base, type: "boolean" }, false);
    ok({ ...base, type: "number", integer: true }, 0);
    ok({ ...base, type: "multi", ...opts }, ["x", "y"]);
    ng({ ...base, type: "text", required: true }, "");
    ng({ ...base, type: "text", format: "email" }, "x");
    ng({ ...base, type: "text", format: "date" }, "2026-13-01");
    ng({ ...base, type: "text", maxLength: 2 }, "abc");
    ng({ ...base, type: "number", integer: true }, 1.5);
    ng({ ...base, type: "number", integer: false, max: 3 }, 4);
    ng({ ...base, type: "number", integer: false }, "4");
    ng({ ...base, type: "boolean" }, "true");
    ng({ ...base, type: "select", ...opts }, "z");
    ng({ ...base, type: "multi", ...opts }, ["x", "x"]);
    ng({ ...base, type: "multi", ...opts, maxItems: 1 }, ["x", "y"]);
  });
  it("opens only safe pages", () => {
    expect(["https://a.example/x", "http://127.0.0.1:1/x"].every(safeUrl)).toBe(true);
    expect(["http://a.example", "javascript:alert(1)", "https://me:pw@a.example", "x"].some(safeUrl)).toBe(false);
  });
});

describe("questions from a tool", () => {
  let faux: FauxProviderRegistration;
  let db: ReturnType<typeof openDatabase>;
  let c: ReturnType<typeof createContainer>;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  let models: any[];
  let events: any[];
  const logs: string[] = [];
  const log = (...a: unknown[]) => void logs.push(JSON.stringify(a));
  const execute = vi.fn<ToolDriver["execute"]>();
  const driver: ToolDriver = {
    kind: "fake", label: "テスト", description: "", multiple: true, fields: [], timeoutMs: 150,
    parseConfig: (raw) => raw,
    discover: async () => [{ name: "act", description: "する", inputSchema: { type: "object", properties: {} }, defaultAction: "allow" }],
    execute,
  };
  const ac = new AbortController();

  beforeEach(async () => {
    execute.mockReset();
    models = [];
    events = [];
    logs.length = 0;
    faux = registerFauxProvider({ api: "faux-q", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    faux.setResponses(
      Array.from({ length: 40 }, () => (ctx: any, o: any) => {
        if (!ctx.tools?.length) {
          models.push({ ctx, o });
          return fauxAssistantMessage("要約です");
        }
        return ctx.messages.at(-1).role === "toolResult" ? fauxAssistantMessage("済み") : fauxAssistantMessage([fauxToolCall("svc__act", {})], { stopReason: "toolUse" });
      }) as any,
    );
    db = openDatabase(":memory:");
    const authSessions = new MemoryAuthSessionStore();
    const logger = { debug: log, info: log, warn: log, error: log };
    c = createContainer(cfg, { stores: createSqliteStores(db, Buffer.alloc(32)), authSessions, logger, toolDrivers: [driver] });
    const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger, auth: c.auth, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    call = async (method, path, body) => {
      const res = await app.request(path, { method, headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await res.text();
      return { status: res.status, json: t ? JSON.parse(t) : undefined };
    };
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-q", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 50_000, maxTokens: 10_000 });
    await call("POST", "/v1/agents", { id: "chat", name: "chat", modelId: "faux/faux-1" });
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "fake", name: "サービス" });
    await call("POST", "/v1/tool-providers/svc/refresh");
    for (const id of ["alice", "bob"]) {
      await call("POST", "/v1/agents", { id, name: id, modelId: "faux/faux-1", systemPrompt: `${id} の役割` });
      await call("PUT", `/v1/bots/${id}`, { name: id, modelId: "faux/faux-1", systemPrompt: `${id} の役割`, tools: [{ providerId: "svc", include: ["act"] }] });
    }
    const orig = c.hub.publish.bind(c.hub);
    c.hub.publish = (e) => (events.push(e), orig(e));
  });
  afterEach(() => faux.unregister());

  const send = (id = "alice") => call("POST", `/v1/bots/${id}/chat/messages`, { text: "やって" });
  const waiting = (n = 1) =>
    vi.waitFor(async () => {
      const { json } = await call("GET", "/v1/questions");
      expect(json).toHaveLength(n);
      return json as any[];
    });
  const answer = (id: string, body: unknown) => call("POST", `/v1/questions/${id}`, body);
  const idle = (id = "alice") =>
    vi.waitFor(async () => {
      expect((await call("GET", `/v1/bots/${id}/chat`)).json.activeRunId).toBeNull();
      expect((await call("GET", `/v1/bots/${id}/chat/messages`)).json.messages.at(-1).role).toBe("assistant");
    });
  const result = async (id = "alice") => ((await call("GET", `/v1/bots/${id}/chat/messages`)).json.messages as any[]).findLast((m) => m.role === "tool").parts[0];
  const asks = (q: QuestionRequest, seen: unknown[] = []) =>
    execute.mockImplementation(async (_p, _t, _a, ctx) => {
      const a = await ctx.ask!(q);
      seen.push(a);
      return { content: [{ type: "text", text: a.action }] };
    });

  it("waits past the time limit and leaves no trace of the answer", async () => {
    const seen: any[] = [];
    asks(FORM, seen);
    await send();
    const [q] = await waiting();
    expect(q).toMatchObject({ agentId: "alice", from: "サービス", request: FORM });
    await new Promise((r) => setTimeout(r, 300));
    expect((await answer(q.id, { action: "accept", values: {} })).status).toBe(400);
    expect((await answer(q.id, { action: "accept", values: { to: SECRET } })).status).toBe(204);
    expect((await answer(q.id, { action: "accept", values: { to: "x" } })).status).toBe(409);
    await idle();
    expect(seen).toEqual([{ action: "accept", values: { to: SECRET } }]);
    expect((await result()).content[0].text).toBe("accept");
    await waiting(0);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const dump = JSON.stringify(tables.map((t) => db.prepare(`SELECT * FROM "${t.name}"`).all()));
    expect(dump).toContain("やって");
    for (const s of [dump, logs.join(), JSON.stringify(events)]) expect(s).not.toContain(SECRET);
    expect(events.map((e) => e.event.type)).toEqual(expect.arrayContaining(["question.asked", "question.resolved"]));
  });

  it("leaves the question and the chosen answer in the conversation, and tells the bot", async () => {
    const q: QuestionRequest = {
      type: "form", message: "社外のメールを読みますか？",
      fields: [
        { name: "choice", label: "選択", required: true, type: "select", options: [{ value: "ONCE", label: "今回だけ許可" }, { value: "NO", label: "許可しない" }] },
        { name: "to", label: "宛先", required: false, type: "text" },
      ],
    };
    execute.mockImplementation(async (_p, _t, _a, ctx) => {
      await ctx.ask!(q);
      return { content: [{ type: "text", text: "長い".repeat(20_000) }] };
    });
    await send();
    const [w] = await waiting();
    expect(await c.stores.openQuestions.list()).toMatchObject([{ id: w.id, record: { result: "cancelled" } }]);
    await answer(w.id, { action: "accept", values: { choice: "ONCE", to: SECRET } });
    await idle();
    const r = await result();
    expect(r.asked).toEqual([{ from: "サービス", type: "form", message: q.message, askedAt: expect.any(String), endedAt: expect.any(String), result: "answered", answers: [{ label: "選択", value: "今回だけ許可" }, { label: "宛先" }] }]);
    // 長い結果でも省かれず、質問は外部の文章として囲む
    const note = r.content.at(-1).text;
    expect(note).toMatch(/^\[karakuri の記録：この道具の途中で、「サービス」がユーザーに確認しました。ユーザーが答えました/);
    expect(note.split("<external-")[0]).toContain("ユーザー本人が karakuri の画面で選んだものです");
    expect(note).toMatch(/<external-\w+>\n質問：社外のメールを読みますか？\n答え：選択：今回だけ許可/);
    expect(JSON.stringify([r, events])).not.toContain(SECRET);
    expect(await c.stores.openQuestions.list()).toEqual([]);
  });

  it("records a refusal and a question that ran out of time", async () => {
    asks(FORM);
    await send();
    await answer((await waiting())[0].id, { action: "decline" });
    await idle();
    expect((await result()).asked).toMatchObject([{ message: "どこ？", result: "declined" }]);
    expect((await result()).content.at(-1).text).not.toContain("ユーザー本人");

    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms?: number, ...a: any[]) => real(fn, ms === 12 * 3600_000 ? 10 : ms, ...a)) as any);
    try {
      await send("bob");
      await idle("bob");
    } finally {
      spy.mockRestore();
    }
    expect((await result("bob")).asked).toMatchObject([{ result: "expired" }]);
  });

  it("leaves a note when the server stops while waiting", async () => {
    asks(FORM);
    await send();
    const [q] = await waiting();
    // 前のサーバーは、待ったまま消えたことにする
    await c.questions.recover();
    const r = await result();
    expect(r).toMatchObject({ callId: q.callId, isError: true, asked: [{ message: "どこ？", result: "cancelled" }] });
    expect(r.content[0].text).toContain("再起動");
    expect(await c.stores.openQuestions.list()).toEqual([]);
    await call("POST", "/v1/bots/alice/chat/abort");
    await waiting(0);
  });

  it("still stops a tool that is slow after the answer", async () => {
    execute.mockImplementation(async (_p, _t, _a, ctx) => {
      await ctx.ask!(FORM);
      return new Promise(() => {});
    });
    await send();
    const [q] = await waiting();
    await answer(q.id, { action: "decline" });
    await idle();
    expect((await result()).content[0].text).toContain("秒以内に終わりませんでした");
  });

  it("keeps the questions of two bots apart", async () => {
    asks(FORM);
    await send("alice");
    await send("bob");
    const qs = await waiting(2);
    const sessions = new Map<string, string>();
    for (const id of ["alice", "bob"]) sessions.set(id, (await call("GET", `/v1/bots/${id}/chat`)).json.id);
    for (const q of qs) expect(q.sessionId).toBe(sessions.get(q.agentId));
    await answer(qs.find((q) => q.agentId === "bob").id, { action: "decline" });
    await idle("bob");
    expect(await waiting()).toMatchObject([{ agentId: "alice" }]);
    expect((await result("bob")).content[0].text).toBe("decline");
    await call("POST", "/v1/bots/alice/chat/abort");
    await waiting(0);
    await idle("alice");
  });

  it("does not show an unsafe page", async () => {
    asks({ type: "url", message: "開いて", url: "javascript:alert(1)" });
    await send();
    await idle();
    expect((await result()).content[0].text).toBe("cancel");
    expect(events.some((e) => e.event.type === "question.asked")).toBe(false);
    expect((await result()).asked).toBeUndefined();
  });

  const lends = () =>
    execute.mockImplementation(async (_p, _t, _a, ctx) => {
      const r = await ctx.generate!(ASK, ac.signal);
      return { content: [{ type: "text", text: r ? r.text : "断られた" }] };
    });

  it("uses the model only after the user agrees, without the conversation", async () => {
    lends();
    await send();
    const [q] = await waiting();
    expect(q.request).toEqual({ type: "model", system: "短く", text: "要約して" });
    expect(models).toEqual([]);
    await answer(q.id, { action: "accept" });
    await idle();
    expect((await result()).content[0].text).toBe("要約です");
    expect(models).toHaveLength(1);
    expect((await result()).asked).toMatchObject([{ type: "model", result: "answered" }]);
    expect(JSON.stringify((await result()).asked)).not.toContain("要約して");
    const { ctx, o } = models[0];
    expect(ctx.systemPrompt).toContain("短く");
    expect(JSON.stringify(ctx)).not.toMatch(/の役割|やって/);
    expect(o.maxTokens).toBe(4096);
  });

  it("follows the setting of the provider, and a refusal", async () => {
    lends();
    await send();
    await answer((await waiting())[0].id, { action: "decline" });
    await idle();
    expect((await result()).content[0].text).toBe("断られた");

    expect((await call("PUT", "/v1/tool-providers/svc", { sampling: "deny" })).json.sampling).toBe("deny");
    await send();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    await idle();
    expect(models).toEqual([]);

    await call("PUT", "/v1/tool-providers/svc", { sampling: "allow" });
    execute.mockImplementation(async (_p, _t, _a, ctx) => {
      const all = [];
      for (let i = 0; i < 11; i++) all.push(await ctx.generate!(ASK));
      return { content: [{ type: "text", text: String(all.filter(Boolean).length) }] };
    });
    await send();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
    await idle();
    expect((await result()).content[0].text).toBe("10");
    expect(models).toHaveLength(10);
    expect(events.filter((e) => e.event.type === "question.asked")).toHaveLength(1);
  });
});
