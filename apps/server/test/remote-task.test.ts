import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import type { Stores, ToolContext, ToolDriver, ToolResult } from "@karakuri/core";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const cfg: ServerConfig = {
  host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
  oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
  webDir: "/nonexistent", localProviders: [],
};

type Wait = { ref: string; o: Pick<ToolContext, "ask" | "generate"> & { signal: AbortSignal; onStatus?(t: string): void }; done(r: ToolResult): void; fail(e: Error): void };

describe("work that continues on another server", () => {
  let faux: FauxProviderRegistration;
  let stores: Stores;
  let waits: Wait[];
  let cancelled: string[];
  let expiresAt: string | undefined;
  let seen: any[];
  const made: ReturnType<typeof createContainer>[] = [];

  const driver = (): ToolDriver => ({
    kind: "mcp-fake", label: "テスト", description: "", multiple: true, fields: [],
    parseConfig: (raw) => raw,
    discover: async () => [
      { name: "build", label: "作る", description: "x", inputSchema: { type: "object", properties: {} }, defaultAction: "allow" },
      { name: "mcp_check_task", description: "x", inputSchema: { type: "object", properties: { id: { type: "string" } } }, defaultAction: "allow" },
    ],
    execute: async (_p, _t, _a, ctx) => ctx.later!({ ref: "R", ...(expiresAt ? { expiresAt } : {}) }),
    tasks: {
      tool: "mcp_check_task",
      wait: (_p, ref, o) =>
        new Promise((resolve, reject) => {
          waits.push({ ref, o, done: resolve, fail: reject });
          o.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      cancel: async (_p, ref) => void cancelled.push(ref),
    },
  });

  async function boot() {
    const authSessions = new MemoryAuthSessionStore();
    const c = createContainer(cfg, { stores, authSessions, logger: silent, toolDrivers: [driver()] });
    made.push(c);
    const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 24 * 3600_000);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await res.text();
      return { status: res.status, json: (t ? JSON.parse(t) : undefined) as any };
    };
    return { c, call };
  }
  let t: Awaited<ReturnType<typeof boot>>;
  const live = () => waits.filter((w) => !w.o.signal.aborted);
  const tools = [{ providerId: "svc", include: ["build", "mcp_check_task"] }];
  const save = (x = tools) => t.call("PUT", "/v1/bots/alice", { name: "alice", modelId: "faux/faux-1", tools: x });
  const inputs = async () => ((await t.call("GET", "/v1/bots/alice/chat/messages")).json.messages as any[]).filter((m) => m.role === "user");
  const jobs = async () => (await t.call("GET", "/v1/bots/alice/jobs")).json as any[];
  const idle = () =>
    vi.waitFor(async () => {
      expect(await stores.inbox.listOpen()).toEqual([]);
      expect((await t.call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
    });
  const begin = async () => {
    const n = live().length;
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "作って" });
    await vi.waitFor(() => expect(live()).toHaveLength(n + 1));
    await idle();
  };

  beforeEach(async () => {
    waits = [];
    cancelled = [];
    seen = [];
    expiresAt = undefined;
    stores = createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32));
    faux = registerFauxProvider({ api: "faux-rt", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    faux.setResponses(
      Array.from({ length: 200 }, () => (ctx: any) => {
        seen.push(ctx);
        const last = ctx.messages.at(-1);
        return last.role === "user" && JSON.stringify(last.content).includes("作って") ? fauxAssistantMessage([fauxToolCall("svc__build", {})], { stopReason: "toolUse" }) : fauxAssistantMessage("はい");
      }) as any,
    );
    t = await boot();
    await t.call("POST", "/v1/providers", { id: "faux", kind: "faux-rt", baseUrl: "http://faux.invalid" });
    await t.call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 100_000, maxTokens: 1000 });
    for (const id of ["chat", "alice"]) await t.call("POST", "/v1/agents", { id, name: id, modelId: "faux/faux-1" });
    await t.call("POST", "/v1/tool-providers", { id: "svc", kind: "mcp-fake", name: "工場" });
    await t.call("POST", "/v1/tool-providers/svc/refresh");
    await save();
    await t.c.remoteTasks.start();
  });
  afterEach(() => {
    for (const c of made.splice(0)) c.remoteTasks.stop();
    faux.unregister();
    vi.useRealTimers();
  });

  it("delivers the result to the bot at the end of the conversation", async () => {
    await begin();
    const before = seen.length;
    expect(await jobs()).toMatchObject([{ remote: true, status: "running", command: "工場：作る" }]);
    live()[0]!.o.onStatus!("半分");
    expect((await t.call("GET", `/v1/bots/alice/jobs/${(await jobs())[0].id}`)).json.output).toBe("半分");
    live()[0]!.done({ content: [{ type: "text", text: "完成品" }] });
    await vi.waitFor(async () => expect(await inputs()).toHaveLength(2));
    await idle();
    const m = (await inputs())[1];
    expect(m.author).toMatchObject({ type: "event", name: "工場" });
    expect(m.parts[0].text).toContain("完成品");
    expect(await jobs()).toMatchObject([{ status: "exited" }]);
    // 前の部分は変わらない
    expect(seen.length).toBeGreaterThan(before);
    const body = (ms: any[]) => ms.map((x) => JSON.stringify([x.role, x.content]));
    const [a, b] = [seen[before - 1], seen[before]];
    expect(b.systemPrompt).toBe(a.systemPrompt);
    expect(JSON.stringify(b.tools)).toBe(JSON.stringify(a.tools));
    expect(body(b.messages).slice(0, a.messages.length)).toEqual(body(a.messages));
  });

  it("tells the bot what the user was asked while waiting", async () => {
    await begin();
    const w = live()[0]!;
    const a = w.o.ask!({ type: "form", message: "続けますか？", fields: [{ name: "ok", label: "続行", required: true, type: "boolean" }] });
    const [q] = await vi.waitFor(async () => {
      const { json } = await t.call("GET", "/v1/questions");
      expect(json).toHaveLength(1);
      return json as any[];
    });
    expect(await stores.openQuestions.list()).toEqual([]);
    await t.call("POST", `/v1/questions/${q.id}`, { action: "accept", values: { ok: true } });
    expect(await a).toEqual({ action: "accept", values: { ok: true } });
    w.done({ content: [{ type: "text", text: "完成品" }] });
    await vi.waitFor(async () => expect(await inputs()).toHaveLength(2));
    await idle();
    expect((await inputs())[1].parts[0].text).toMatch(/完成品[\s\S]*質問：続けますか？\n答え：続行：はい/);
  });

  it("keeps waiting after a restart, and delivers what was not delivered", async () => {
    await begin();
    t.c.remoteTasks.stop();
    expect(live()).toHaveLength(0);
    const [one] = await stores.remoteTasks.list();
    await stores.remoteTasks.upsert({ ...one!, id: "task_old", status: "done", result: "届いていない", endedAt: new Date().toISOString() });
    t = await boot();
    await t.c.remoteTasks.start();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    expect(live()[0]!.ref).toBe("R");
    live()[0]!.done({ content: [{ type: "text", text: "完成品" }] });
    await vi.waitFor(async () => expect(JSON.stringify(await inputs())).toMatch(/届いていない.*完成品/s));
    await idle();
    expect((await stores.remoteTasks.list()).every((x) => x.delivered)).toBe(true);
  });

  it("tries again when it cannot be reached, and at once after the provider changes", async () => {
    await begin();
    live()[0]!.fail(new Error("つながりません"));
    await vi.waitFor(async () => expect((await t.call("GET", `/v1/bots/alice/jobs/${(await jobs())[0].id}`)).json.output).toContain("つながりません"));
    expect(waits).toHaveLength(1);
    await t.call("PUT", "/v1/tool-providers/svc", { name: "工場2" });
    await vi.waitFor(() => expect(waits).toHaveLength(2));
    expect(await jobs()).toMatchObject([{ status: "running", command: "工場2：作る" }]);
  });

  it("stops from the screen without telling the bot", async () => {
    await begin();
    const r = await t.call("POST", `/v1/bots/alice/jobs/${(await jobs())[0].id}/stop`);
    expect(r.json.status).toBe("stopped");
    expect(cancelled).toEqual(["R"]);
    await idle();
    expect(await inputs()).toHaveLength(1);
  });

  it("gives up at the server's deadline and says so", async () => {
    expiresAt = new Date(Date.now() + 400).toISOString();
    await begin();
    await vi.waitFor(async () => expect(JSON.stringify(await inputs())).toContain("期限までに終わりませんでした"), 3000);
    await idle();
    expect(await jobs()).toMatchObject([{ status: "timeout" }]);
  });

  it("shows a question in the conversation even when nothing is running", async () => {
    await begin();
    const answer = live()[0]!.o.ask!({ type: "form", message: "色は？", fields: [{ name: "c", label: "色", required: true, type: "text" }] });
    await vi.waitFor(async () => expect((await t.call("GET", "/v1/questions")).json).toHaveLength(1));
    const [q] = (await t.call("GET", "/v1/questions")).json;
    expect(q).toMatchObject({ background: true, agentId: "alice", from: "工場" });
    expect((await t.call("POST", `/v1/questions/${q.id}`, { action: "accept", values: { c: "赤" } })).status).toBeLessThan(300);
    expect(await answer).toEqual({ action: "accept", values: { c: "赤" } });
    expect((await t.call("GET", "/v1/questions")).json).toEqual([]);
  });

  it("stops what belongs to a removed tool, bot or provider", async () => {
    await begin();
    await save([]);
    await vi.waitFor(() => expect(cancelled).toEqual(["R"]));
    expect(live()).toHaveLength(0);
    await save();
    await begin();
    await t.call("DELETE", "/v1/bots/alice");
    expect(live()).toHaveLength(0);
    expect(await stores.remoteTasks.list()).toEqual([]);
  });

  it("tells a chat how to check, and answers when asked", async () => {
    await t.call("PUT", "/v1/agents/chat", { name: "chat", modelId: "faux/faux-1", tools });
    const ctx = { runId: "r", sessionId: "s", callId: "c" };
    const specs = await t.c.tools.collect((await stores.agents.get("chat"))!);
    const run = (name: string, args: object) => specs.find((s) => s.name === `svc__${name}`)!.execute(args, ctx).then((r) => (r.content[0] as { text: string }).text);
    const said = await run("build", {});
    expect(said).toContain("自動では届きません");
    const id = /ID: (\S+?)）/.exec(said)![1]!;
    expect(await run("mcp_check_task", {})).toContain(id);
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    live()[0]!.done({ content: [{ type: "text", text: "完成品" }] });
    await vi.waitFor(async () => expect(await run("mcp_check_task", { id })).toContain("完成品"));
    await expect(run("mcp_check_task", { id: "task_x" })).rejects.toThrow("ありません");
  });

  it("limits how much one bot can leave waiting", async () => {
    const [spec] = await t.c.tools.collect((await stores.agents.get("alice"))!);
    const go = () => spec!.execute({}, { runId: "r", sessionId: "s", callId: "c" });
    for (let i = 0; i < 10; i++) await go();
    await expect(go()).rejects.toThrow("10 件まで");
  });
});
