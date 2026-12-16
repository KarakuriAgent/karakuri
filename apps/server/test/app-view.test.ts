import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { mcpHttpTools } from "@karakuri/tools-mcp";
import type { Stores } from "@karakuri/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const HTML = "<!doctype html><p>board</p>";
const schema = { type: "object", properties: {} };

describe("views provided by an MCP server", () => {
  let faux: FauxProviderRegistration;
  let stores: Stores;
  let c: ReturnType<typeof createContainer>;
  let request: (method: string, path: string, body?: unknown, auth?: boolean) => Promise<Response>;
  let calls: string[];
  let capabilities: any;
  let csp: object;
  let mimeType: string;
  let contexts: any[];
  let stop: () => Promise<void>;

  const call = async (method: string, path: string, body?: unknown) => {
    const r = await request(method, path, body);
    return { status: r.status, json: (await r.json()) as any };
  };

  beforeEach(async () => {
    calls = [];
    contexts = [];
    csp = { connectDomains: ["https://api.example.com", "https://x.example.com; script-src *", "http://plain.example.com", "'self'"], resourceDomains: ["https://*.cdn.example.com/"] };
    mimeType = "text/html;profile=mcp-app";
    const cache = { ttlMs: 0, cacheScope: "private" };
    const answer = (method: string, params: any): object => {
      capabilities = params?._meta?.["io.modelcontextprotocol/clientCapabilities"] ?? capabilities;
      if (method === "server/discover") return { supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {} }, serverInfo: { name: "t", version: "1" }, ...cache };
      if (method === "tools/list")
        return {
          tools: [
            { name: "board", title: "一覧", inputSchema: schema, _meta: { ui: { resourceUri: "ui://t/board" } } },
            { name: "move", inputSchema: schema },
            { name: "other", inputSchema: schema },
            { name: "poll", inputSchema: schema, _meta: { ui: { visibility: ["app"] } } },
            { name: "secret", inputSchema: schema, _meta: { ui: { visibility: ["model"] } } },
          ],
          ...cache,
        };
      if (method === "resources/read") return { contents: [{ uri: params.uri, mimeType, text: HTML, _meta: { ui: { csp } } }], ...cache };
      if (method === "tools/call") {
        calls.push(params.name);
        return { content: [{ type: "text", text: `ran ${params.name}` }], structuredContent: { n: 1 } };
      }
      return {};
    };
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const x of req) chunks.push(x as Buffer);
      if (req.method !== "POST") return void res.writeHead(405).end();
      const m = JSON.parse(Buffer.concat(chunks).toString());
      if (m.id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { resultType: "complete", ...answer(m.method, m.params) } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    faux = registerFauxProvider({ api: "faux-app", provider: "p", models: [{ id: "faux-1" }] } as never);
    stores = createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32));
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(
      {
        host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
        oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
        webDir: "/nonexistent", localProviders: [],
      },
      { stores, authSessions, logger: silent, toolDrivers: [mcpHttpTools()] },
    );
    const app = createApp({ ...c, logger: silent, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    request = async (method, path, body, auth = true) =>
      app.request(path, { method, headers: { origin: ORIGIN, ...(auth ? { cookie: `${SESSION_COOKIE}=${token}` } : {}), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await stores.providers.upsert({ id: "p", kind: "faux-app", baseUrl: "http://faux.invalid" } as never);
    await stores.models.upsert({ id: "m", providerId: "p", modelId: "faux-1", name: "m", contextWindow: 50_000, maxTokens: 1000, reasoning: false, input: ["text"] } as never);
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "mcp-http", name: "看板", config: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, auth: "none" } });
    await c.tools.refresh("svc");
    await bot({});
    stop = async () => {
      await c.tools.closeAll();
      faux.unregister();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    };
  });
  afterEach(() => stop());

  const policy = (action: string) => ({ action, rules: [] });
  const bot = (policies: object) =>
    c.config.putAgent({ id: "a", name: "秘書", modelId: "m", systemPrompt: "", thinkingLevel: "off", tools: [{ providerId: "svc", include: ["board", "move", "secret"], settings: {}, policies: { board: policy("allow"), ...policies } }] } as never, { kind: "bot" });
  const run = async () => {
    const replies: any[] = [fauxAssistantMessage([fauxToolCall("svc__board", { q: 1 })], { stopReason: "toolUse" })];
    faux.setResponses(Array.from({ length: 4 }, () => (ctx: any) => (contexts.push(JSON.parse(JSON.stringify(ctx))), replies.shift() ?? fauxAssistantMessage("済み"))) as any);
    await c.bots.send("a", { text: "見せて" });
    await vi.waitFor(async () => expect(await stores.inbox.listOpen()).toEqual([]), 10_000);
    const { messages } = await c.bots.listMessages("a", { limit: 50 } as never);
    return messages.flatMap((m) => m.parts).find((p) => p.type === "toolResult")! as any;
  };

  it("keeps the view with the result, and tells the model only that it was shown", async () => {
    expect((await c.tools.get("svc")).tools.map((t) => t.name)).not.toContain("poll");
    const part = await run();
    expect(part.appId).toBeTruthy();
    expect(capabilities.extensions["io.modelcontextprotocol/ui"]).toEqual({ mimeTypes: ["text/html;profile=mcp-app"] });
    const seen = JSON.stringify(contexts.at(-1));
    expect(seen).toContain("ran board");
    expect(seen).toContain("ユーザーに見えています");
    expect(seen).not.toContain(part.appId);
    expect(seen).not.toContain("<p>board</p>");
    expect((await call("GET", `/v1/apps/${part.appId}`)).json).toMatchObject({ title: "一覧", from: "看板", args: { q: 1 }, result: { structuredContent: { n: 1 } }, definition: { name: "board" } });
  });

  it("serves the page in a sandbox that reaches only what the user allowed", async () => {
    const { appId } = await run();
    const frame = async () => {
      const r = await request("GET", `/v1/apps/${appId}/frame`);
      expect(await r.text()).toBe(HTML);
      return r.headers.get("content-security-policy")!;
    };
    const before = await frame();
    expect(before).toContain("sandbox allow-scripts;");
    expect(before).not.toContain("allow-same-origin");
    expect(before).toContain("connect-src 'none'");
    expect(before).not.toContain("example.com");
    // 形の合わない宣言は、聞くところにも出さない
    expect((await call("GET", `/v1/apps/${appId}`)).json.blocked).toEqual(["https://api.example.com", "https://*.cdn.example.com"]);
    expect((await call("POST", `/v1/apps/${appId}/allow`)).json.blocked).toEqual([]);
    const after = await frame();
    expect(after).toContain("connect-src https://api.example.com;");
    expect(after).toContain("script-src 'unsafe-inline' https://*.cdn.example.com;");
    expect((await request("GET", `/v1/apps/${appId}/frame`, undefined, false)).status).toBe(401);
  });

  it("runs tools from the view only within what the bot may use, and asks first", async () => {
    const { appId } = await run();
    calls = [];
    const use = async (name: string, confirmed?: boolean) => (await call("POST", `/v1/apps/${appId}/tools`, { name, args: {}, ...(confirmed ? { confirmed } : {}) })).json;
    expect(await use("move")).toEqual({ confirm: { label: "move" } });
    expect(await use("poll")).toEqual({ confirm: { label: "poll" } });
    for (const name of ["other", "secret", "nothing", "mcp_read_resource"]) expect((await use(name, true)).result.isError).toBe(true);
    expect(calls).toEqual([]);
    expect((await use("move", true)).result).toMatchObject({ content: [{ text: "ran move" }], structuredContent: { n: 1 } });
    expect((await use("poll", true)).result.structuredContent).toEqual({ n: 1 });
    await bot({ move: policy("allow") });
    expect((await use("move")).result.content[0].text).toBe("ran move");
    await bot({ move: policy("deny") });
    expect((await use("move", true)).result.isError).toBe(true);
    await c.config.putAgent({ id: "a", name: "秘書", modelId: "m", systemPrompt: "", thinkingLevel: "off", tools: [] } as never, { kind: "bot" });
    expect((await use("poll", true)).result.isError).toBe(true);
    expect(calls).toEqual(["move", "poll", "move"]);
  });

  it("gives the result even when the page is unusable", async () => {
    mimeType = "text/html";
    const part = await run();
    expect(part.appId).toBeUndefined();
    expect(JSON.stringify(part.content)).toContain("ran board");
  });

  it("goes away with the conversation", async () => {
    const { appId } = await run();
    const { sessionId } = (await stores.appViews.get(appId))!;
    await stores.messages.deleteBySession(sessionId);
    expect((await call("GET", `/v1/apps/${appId}`)).status).toBe(404);
  });
});
