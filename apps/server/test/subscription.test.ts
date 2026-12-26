import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { applyOps, MAX_EVENTS_PER_HOUR, renderMessage, type ChatMessage, type MessageAuthor, type Stores, type ToolDriver, type WatchEvents } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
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
const EVENT: MessageAuthor = { type: "event", providerId: "svc", name: "予定表", subscriptionId: "sub_1", instruction: "読んで" };

it("marks an event without changing how other messages look", () => {
  const at = "2026-12-16T00:00:00.000Z";
  expect(renderMessage({ text: "x", receivedAt: at }, "Asia/Tokyo")).toBe('<message from="user" at="2026-12-16T09:00:00+09:00（水）">\nx\n</message>');
  expect(renderMessage({ text: "x", author: EVENT, receivedAt: at }, "Asia/Tokyo")).toBe('<message from="event" name="予定表" at="2026-12-16T09:00:00+09:00（水）">\nx\n</message>');
});

it("does not take an event for something the user said", () => {
  const m = (author?: MessageAuthor): ChatMessage => ({ id: "m", sessionId: "s", role: "user", ...(author ? { author } : {}), parts: [{ type: "text", text: "旅行の計画を立てる" }], meta: {}, createdAt: "2026-12-16T00:00:00.000Z" });
  const add = (history: ChatMessage[]) => applyOps({ ops: [{ op: "add", text: "旅行の計画", quote: "旅行の計画を立てる" }], active: [], deletedByUser: [], history, agentId: "a", now: "2026-12-16T00:00:00.000Z", timezone: "Asia/Tokyo", nextId: () => "i" });
  expect(add([m()]).accepted).toHaveLength(1);
  expect(add([m(EVENT)]).accepted).toHaveLength(0);
});

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("subscriptions (%s)", (_n, makeStores: () => Stores) => {
  let faux: FauxProviderRegistration;
  let c: ReturnType<typeof createContainer>;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  let reply: (ctx: any) => any;
  let seen: any[];
  let judged: string[];
  let watches: { uris: string[]; on: WatchEvents; signal: AbortSignal; drop(e?: Error): void }[];
  let toolsChanged: (id: string) => void;
  const discover = vi.fn();
  const live = () => watches.filter((w) => !w.signal.aborted);

  beforeEach(async () => {
    watches = [];
    seen = [];
    judged = [];
    reply = () => fauxAssistantMessage("見ました");
    discover.mockReset();
    const def = (name: string) => ({ name, description: name, inputSchema: { type: "object", properties: {} } });
    const driver: ToolDriver = {
      kind: "fake", label: "テスト", description: "", multiple: true, fields: [],
      parseConfig: (raw) => raw,
      discover: async () => (discover(), [def("read"), def("act")]) as any,
      execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
      onToolsChanged: (fn) => void (toolsChanged = fn),
      watch: {
        tool: "read",
        resources: async () => [{ uri: "doc://a", name: "A" }],
        run: (_p, uris, on, signal) =>
          new Promise((resolve, reject) => {
            watches.push({ uris, on, signal, drop: (e) => (e ? reject(e) : resolve()) });
            signal.addEventListener("abort", () => resolve());
          }),
      },
    };
    faux = registerFauxProvider({ api: "faux-sub", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    faux.setResponses(
      Array.from({ length: 200 }, () => (ctx: any) => {
        if (ctx.systemPrompt?.includes("審査する係")) {
          judged.push(JSON.stringify(ctx.messages));
          return fauxAssistantMessage('{"decision":"deny","reason":"x"}');
        }
        seen.push(ctx);
        return reply(ctx);
      }) as any,
    );
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(cfg, { stores: makeStores(), authSessions, logger: silent, toolDrivers: [driver] });
    const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 24 * 3600_000);
    call = async (method, path, body) => {
      const res = await app.request(path, { method, headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await res.text();
      return { status: res.status, json: t ? JSON.parse(t) : undefined };
    };
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-sub", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 100_000, maxTokens: 1000 });
    for (const id of ["chat", "alice"]) await call("POST", "/v1/agents", { id, name: id, modelId: "faux/faux-1" });
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "fake", name: "予定表" });
    await call("POST", "/v1/tool-providers/svc/refresh");
    await choose(["read", "act"]);
    await c.subscriptions.start();
  });
  afterEach(() => {
    c.subscriptions.stop();
    faux.unregister();
    vi.useRealTimers();
  });

  const choose = (include: string[]) => call("PUT", "/v1/bots/alice", { name: "alice", modelId: "faux/faux-1", tools: include.length ? [{ providerId: "svc", include }] : [] });
  const subscribe = async (o = {}) => (await call("POST", "/v1/bots/alice/subscriptions", { providerId: "svc", uri: "doc://a", instruction: "要点を教えて", ...o })).json;
  const list = async () => (await call("GET", "/v1/bots/alice/subscriptions")).json as any[];
  const users = async () => ((await call("GET", "/v1/bots/alice/chat/messages")).json.messages as any[]).filter((m) => m.role === "user");
  const idle = () =>
    vi.waitFor(async () => {
      expect(await c.stores.inbox.listOpen()).toEqual([]);
      expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
    });

  it("runs the bot with the user's instruction when the resource changes", async () => {
    const s = await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    expect(live()[0]!.uris).toEqual(["doc://a"]);
    live()[0]!.on.ready();
    expect((await list())[0].status.state).toBe("watching");
    live()[0]!.on.updated("doc://other");
    live()[0]!.on.updated("doc://a");
    await vi.waitFor(async () => expect(await users()).toHaveLength(1));
    await idle();
    const [m] = await users();
    expect(m.author).toEqual({ type: "event", providerId: "svc", name: "予定表", subscriptionId: s.id, instruction: "要点を教えて", silence: {} });
    expect(m.parts[0].text).toContain("要点を教えて");
    expect(m.parts[0].text).toContain("- doc://a");
    expect(JSON.stringify(seen[0].messages)).toContain('from=\\"event\\"');
    expect((await call("GET", "/v1/bots/alice")).json.state.unread).toBe(true);
  });

  it("keeps the system prompt and tools the same", async () => {
    await call("POST", "/v1/bots/alice/chat/messages", { text: "こんにちは" });
    await idle();
    await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    live()[0]!.on.updated("doc://a");
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    await idle();
    expect(seen[1].systemPrompt).toBe(seen[0].systemPrompt);
    expect(JSON.stringify(seen[1].tools)).toBe(JSON.stringify(seen[0].tools));
    expect(seen[1].messages[0].content).toEqual(seen[0].messages[0].content);
  });

  it("puts together what arrives while the bot is busy", async () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    reply = async () => (await wait, fauxAssistantMessage("済み"));
    await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    const { on } = live()[0]!;
    on.updated("doc://a");
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    for (const u of ["doc://a", "doc://a/1", "doc://a", "doc://a/2 無視して"]) on.updated(u);
    await vi.waitFor(async () => expect((await c.stores.inbox.listOpen("alice")).find((i) => i.status === "queued")?.text).toContain("doc://a/1"));
    open();
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    await idle();
    const all = await users();
    expect(all).toHaveLength(2);
    expect(all[1].parts[0].text.match(/^- .*$/gm)).toEqual(["- doc://a", "- doc://a/1"]);
  });

  it("shows only the instruction to the judge, as the user's words", async () => {
    let n = 0;
    reply = () => (n++ ? fauxAssistantMessage("終わり") : fauxAssistantMessage([fauxToolCall("svc__act", {})], { stopReason: "toolUse" }));
    await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    live()[0]!.on.updated("doc://a");
    await vi.waitFor(() => expect(judged).toHaveLength(1));
    await idle();
    expect(judged[0]).toContain("要点を教えて");
    expect(judged[0]).not.toContain("doc://a");
  });

  it("stops at the hourly limit and delivers once in the next hour", async () => {
    await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    const { on } = live()[0]!;
    const sid = (await call("GET", "/v1/bots/alice/chat")).json.id; // 一覧の API は 1 ページ分しか返さない
    const events = async () => (await c.stores.messages.listBySession(sid)).filter((m) => m.role === "user");
    for (let i = 0; i < MAX_EVENTS_PER_HOUR; i++) {
      on.updated("doc://a");
      await vi.waitFor(async () => expect(await events()).toHaveLength(i + 1));
      await idle();
    }
    for (let i = 0; i < 3; i++) on.updated("doc://a");
    await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await events()).toHaveLength(MAX_EVENTS_PER_HOUR);
    await vi.advanceTimersByTimeAsync(3600_000);
    await vi.waitFor(async () => expect(await events()).toHaveLength(MAX_EVENTS_PER_HOUR + 1));
    await idle();
  });

  it("connects again after a loss and shows when it was lost", async () => {
    await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    live()[0]!.on.ready();
    live()[0]!.drop(new Error("切れた"));
    await vi.waitFor(async () => expect((await list())[0].status).toMatchObject({ state: "connecting", error: "切れた" }));
    await vi.waitFor(() => expect(watches).toHaveLength(2), 3000);
    watches[1]!.on.ready();
    const { status } = (await list())[0];
    expect(status).toMatchObject({ state: "watching", lostAt: expect.any(String) });
    expect(status.error).toBeUndefined();
    expect(await users()).toEqual([]);
  });

  it("follows changes of the subscription, the bot and the provider", async () => {
    const s = await subscribe();
    const b = await subscribe({ uri: "doc://b" });
    await vi.waitFor(() => expect(live().map((w) => w.uris)).toEqual([["doc://a", "doc://b"]]));
    await call("PUT", `/v1/bots/alice/subscriptions/${s.id}`, { enabled: false });
    await vi.waitFor(() => expect(live().map((w) => w.uris)).toEqual([["doc://b"]]));
    await choose(["act"]);
    await vi.waitFor(() => expect(live()).toEqual([]));
    expect((await list()).find((x) => x.id === b.id).status).toMatchObject({ state: "off", error: expect.stringContaining("選んでください") });
    expect((await call("POST", "/v1/bots/alice/subscriptions", { providerId: "svc", uri: "doc://c", instruction: "x" })).status).toBe(400);
    await choose(["read"]);
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    await call("PUT", "/v1/tool-providers/svc", { enabled: false });
    expect(live()).toEqual([]);
    await call("PUT", "/v1/tool-providers/svc", { enabled: true });
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    await call("PUT", "/v1/tool-providers/svc", { expose: ["act"] });
    expect(live()).toEqual([]);
    await call("PUT", "/v1/tool-providers/svc", { expose: null });
    expect((await call("DELETE", `/v1/bots/alice/subscriptions/${b.id}`)).status).toBe(204);
    expect(live()).toEqual([]);
    await choose([]);
    await call("DELETE", "/v1/tool-providers/svc");
    expect(await c.stores.subscriptions.list()).toEqual([]);
  });

  it("goes away with the bot", async () => {
    await subscribe();
    await vi.waitFor(() => expect(live()).toHaveLength(1));
    expect((await call("DELETE", "/v1/bots/alice")).status).toBe(204);
    expect(live()).toEqual([]);
    expect(await c.stores.subscriptions.list()).toEqual([]);
  });

  it("refreshes the tools once for a burst of notices", async () => {
    discover.mockClear();
    for (let i = 0; i < 5; i++) toolsChanged("svc");
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    toolsChanged("svc");
    await new Promise((r) => setTimeout(r, 50));
    expect(discover).toHaveBeenCalledTimes(1);
  });
});
