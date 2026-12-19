import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { excerpt, type PushDevice, type PushMessage, type PushResult, type Stores, type ToolDriver } from "@karakuri/core";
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
const DELAY = 80;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const target = (n: string) => ({ kind: "web", endpoint: `https://push.example/${n}`, keys: { p256dh: "cA", auth: "YQ" } });

describe("excerpt", () => {
  it("drops markdown and shortens", () => {
    expect(excerpt("# 見出し\n\n- **太字** と [リンク](https://x.test/a)\n```ts\nconst a = 1\n```")).toBe("見出し ・太字 と リンク const a = 1");
    expect(excerpt("😀".repeat(200))).toBe(`${"😀".repeat(150)}…`);
  });
});

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("notifications (%s)", (_n, makeStores: () => Stores) => {
  let faux: FauxProviderRegistration;
  let stores: Stores;
  let c: ReturnType<typeof createContainer>;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  let sent: (PushMessage & { to: string })[];
  let result: (d: PushDevice) => PushResult;
  let reply: (ctx: any) => any;
  let ask: boolean;

  beforeEach(async () => {
    sent = [];
    ask = false;
    result = () => ({ status: "ok" });
    reply = () => fauxAssistantMessage("**できました**");
    faux = registerFauxProvider({ api: "faux-n", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    faux.setResponses(Array.from({ length: 40 }, () => (ctx: any) => reply(ctx)) as any);
    const driver: ToolDriver = {
      kind: "fake", label: "テスト", description: "", multiple: true, fields: [], parseConfig: (r) => r,
      discover: async () => [{ name: "act", description: "する", inputSchema: { type: "object", properties: {} }, defaultAction: "ask" }],
      execute: async (_p, _t, _a, ctx: any) => {
        if (ask) await ctx.ask({ type: "form", message: "秘密の質問", fields: [] });
        return { content: [{ type: "text", text: "ok" }] };
      },
    };
    stores = makeStores();
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(cfg, {
      stores, authSessions, logger: silent, toolDrivers: [driver], notifyDelayMs: DELAY,
      pushSenders: [{ kind: "web", publicKey: async () => "pub", send: async (d, m) => (sent.push({ ...m, to: String(d.target.endpoint).split("/").at(-1)! }), result(d)) }],
    });
    (c.notifications as any).d.retryMs = [1, 1];
    await c.notifications.start();
    const app = createApp({ ...c, logger: silent, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    call = async (method, path, body) => {
      const res = await app.request(path, { method, headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await res.text();
      return { status: res.status, json: t.startsWith("{") || t.startsWith("[") ? JSON.parse(t) : t };
    };
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-n", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 50_000, maxTokens: 10_000 });
    await call("POST", "/v1/agents", { id: "chat", name: "chat", modelId: "faux/faux-1" });
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "fake", name: "サービス" });
    await call("POST", "/v1/tool-providers/svc/refresh");
    for (const id of ["alice", "bob"]) await call("POST", "/v1/bots", { id, name: id.toUpperCase(), modelId: "faux/faux-1", tools: [{ providerId: "svc", include: ["act"] }] });
    expect((await call("POST", "/v1/push/devices", { target: target("one"), label: "電話" })).status).toBe(201);
  });
  afterEach(() => {
    c.notifications.stop();
    faux.unregister();
  });

  const send = (text = "やって", id = "alice") => call("POST", `/v1/bots/${id}/chat/messages`, { text });
  const idle = (id = "alice") => vi.waitFor(async () => expect((await call("GET", `/v1/bots/${id}`)).json.state.running).toBe(false));
  const arrives = (n = 1) => vi.waitFor(() => expect(sent).toHaveLength(n));
  const acting = (n = 1) => (ctx: any) =>
    ctx.messages.at(-1).role === "toolResult" ? fauxAssistantMessage("済み") : fauxAssistantMessage(Array.from({ length: n }, () => fauxToolCall("svc__act", { secret: "hunter2" })), { stopReason: "toolUse" });
  const pending = (n = 1) => vi.waitFor(async () => {
    const { json } = await call("GET", "/v1/approvals");
    expect(json).toHaveLength(n);
    return json as any[];
  });

  it("tells about a reply and a failure, but not one the user stopped", async () => {
    await send();
    await arrives();
    expect(sent[0]).toMatchObject({ title: "ALICE", body: "できました", path: "/b/alice" });
    reply = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "壊れた" });
    await send();
    await arrives(2);
    expect(sent[1]!.body).toMatch(/^失敗しました：.*壊れた/);
    expect(sent[1]!.tag).toBe(sent[0]!.tag);

    reply = acting();
    await send();
    await pending();
    await call("POST", "/v1/bots/alice/chat/abort");
    await idle();
    await sleep(DELAY * 3);
    expect(sent).toHaveLength(2);
  });

  it("stays quiet about what was seen, even when that arrives first", async () => {
    const { json } = await send();
    await call("POST", "/v1/notifications/seen", { ids: [json.runId] });
    await idle();
    await sleep(DELAY * 3);
    expect(sent).toEqual([]);
  });

  it("stays quiet when a failure to start was returned to the sender", async () => {
    await stores.models.delete("faux/faux-1");
    expect((await send()).status).toBeGreaterThanOrEqual(400);
    await sleep(DELAY * 3);
    expect(sent).toEqual([]);
  });

  it("does not tell about work another bot asked for, only the answer to the asker", async () => {
    reply = (ctx) => {
      const all = JSON.stringify(ctx.messages);
      if (ctx.systemPrompt.includes("「BOB」")) return fauxAssistantMessage("BOB の答え");
      return all.includes("BOB の答え") ? fauxAssistantMessage("まとめ") : ctx.messages.at(-1).role === "toolResult" ? fauxAssistantMessage("頼みました") : fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "頼む" })], { stopReason: "toolUse" });
    };
    await send();
    await vi.waitFor(() => expect(sent.map((s) => s.body)).toContain("まとめ"));
    await sleep(DELAY * 3);
    expect(sent.every((s) => s.title === "ALICE")).toBe(true);
  });

  it("sends one message for parallel approvals, without the arguments", async () => {
    reply = acting(2);
    await send();
    await pending(2);
    await arrives();
    await sleep(DELAY * 2);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toBe("2 件の承認を待っています");
    expect(JSON.stringify(sent)).not.toContain("hunter2");
    expect(sent[0]!.ttlSeconds).toBeGreaterThan(11 * 3600);
  });

  it("stays quiet about an approval that was decided or seen in time", async () => {
    reply = acting();
    const { json } = await send();
    const [a] = await pending();
    await call("POST", "/v1/notifications/seen", { ids: [json.runId] });
    await call("POST", `/v1/approvals/${a.id}`, { decision: "approve" });
    await idle();
    await send("もう一度");
    const [b] = await pending();
    await call("POST", "/v1/notifications/seen", { ids: [b.id] });
    await sleep(DELAY * 3);
    expect(sent).toEqual([]);
  });

  it("sends approvals even for a bot and a chat turned off, but nothing else", async () => {
    await call("PUT", "/v1/bots/alice", { name: "ALICE", modelId: "faux/faux-1", notify: false });
    await call("PUT", "/v1/agents/chat", { name: "chat", modelId: "faux/faux-1", notify: false, tools: [{ providerId: "svc", include: ["act"] }] });
    // 省略しても、オフのまま
    expect((await call("PUT", "/v1/bots/alice", { name: "ALICE", modelId: "faux/faux-1" })).json.notify).toBe(false);
    ask = true;
    reply = acting();
    await send();
    await arrives();
    expect(sent[0]!.body).toBe("承認を待っています：svc__act");
    await call("POST", `/v1/approvals/${(await pending())[0].id}`, { decision: "approve" });
    const q = await vi.waitFor(async () => {
      const { json } = await call("GET", "/v1/questions");
      expect(json).toHaveLength(1);
      return json[0];
    });
    await sleep(DELAY * 2);
    await call("POST", `/v1/questions/${q.id}`, { action: "decline" });
    await idle();

    const { json: s } = await call("POST", "/v1/sessions", { title: "調べもの" });
    const done = call("POST", `/v1/sessions/${s.id}/messages`, { text: "やって" });
    await arrives(2);
    expect(sent[1]).toMatchObject({ title: "調べもの", path: `/c/${s.id}` });
    ask = false;
    await call("POST", `/v1/approvals/${(await pending())[0].id}`, { decision: "approve" });
    await done;
    await sleep(DELAY * 3);
    expect(sent).toHaveLength(2);
  });

  it("tells about a question without its content, and about a chat reply once", async () => {
    ask = true;
    reply = acting();
    await send();
    await call("POST", `/v1/approvals/${(await pending())[0].id}`, { decision: "approve" });
    await arrives();
    expect(sent[0]!.body).toBe("「サービス」が答えを待っています");
    reply = () => fauxAssistantMessage("チャットの答え");
    const { json: s } = await call("POST", "/v1/sessions", {});
    await call("POST", `/v1/sessions/${s.id}/messages`, { text: "こんにちは" });
    await arrives(2);
    await sleep(DELAY * 2);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ title: "こんにちは", body: "チャットの答え", path: `/c/${s.id}` });
  });

  it("drops dead devices, retries, and keeps one failure away from the others", async () => {
    await sleep(5); // 登録した順に並ぶ
    await call("POST", "/v1/push/devices", { target: target("two"), label: "PC" });
    await call("POST", "/v1/push/devices", { target: target("three"), label: "古い" });
    result = (d) => (String(d.target.endpoint).endsWith("two") ? { status: "retry", error: "HTTP 503" } : String(d.target.endpoint).endsWith("three") ? { status: "gone" } : { status: "ok" });
    await send();
    await arrives(5);
    await vi.waitFor(async () => {
      const { devices } = (await call("GET", "/v1/push")).json;
      expect(devices.map((d: any) => [d.label, d.lastError?.message])).toEqual([["電話", undefined], ["PC", "HTTP 503"]]);
    });
    expect(sent.filter((s) => s.to === "two")).toHaveLength(3);
    result = () => ({ status: "ok" });
    const pc = (await call("GET", "/v1/push")).json.devices[1];
    expect((await call("POST", `/v1/push/devices/${pc.id}/test`)).json).toEqual({ ok: true });
    expect((await call("GET", "/v1/push")).json.devices[1].lastError).toBeUndefined();
  });

  it("keeps one entry per endpoint, hides the address, and checks input", async () => {
    await call("POST", "/v1/push/devices", { target: target("one"), label: "電話 2" });
    const { json } = await call("GET", "/v1/push");
    expect(json).toEqual({ publicKey: "pub", kinds: ["web"], devices: [{ id: expect.any(String), label: "電話 2", createdAt: expect.any(String) }] });
    expect((await stores.pushDevices.list())[0]).toMatchObject({ email: "me@example.com", target: { origin: ORIGIN } });
    expect((await call("POST", "/v1/push/devices", { target: { ...target("x"), endpoint: "http://push.example/x" }, label: "x" })).status).toBe(400);
    const id = json.devices[0].id;
    expect((await call("DELETE", `/v1/push/devices/${id}`)).status).toBe(204);
    expect((await call("DELETE", `/v1/push/devices/${id}`)).status).toBe(404);
    await call("POST", "/v1/push/devices", { target: target("one"), label: "電話" });
    await c.notifications.start((email) => email !== "me@example.com");
    expect(await stores.pushDevices.list()).toEqual([]);
  });
});

it("serves the files needed to install the app without login", async () => {
  const webDir = mkdtempSync(join(tmpdir(), "krk-web-"));
  try {
    for (const f of ["index.html", "manifest.webmanifest", "sw.js", "icon-192.png"]) writeFileSync(join(webDir, f), "{}");
    const c = createContainer(cfg, { stores: createMemoryStores(), authSessions: new MemoryAuthSessionStore(), logger: silent });
    const app = createApp({ ...c, logger: silent, version: "test", webDir });
    const get = (p: string) => app.request(p);
    expect((await get("/manifest.webmanifest")).headers.get("content-type")).toContain("json");
    expect((await get("/icon-192.png")).status).toBe(200);
    const sw = await get("/sw.js");
    expect([sw.status, sw.headers.get("cache-control"), sw.headers.get("content-type")]).toEqual([200, "no-cache", expect.stringContaining("javascript")]);
    expect((await get("/b/alice")).status).toBe(302);
  } finally {
    rmSync(webDir, { recursive: true });
  }
});
