import { createMemoryStores } from "@karakuri/store-memory";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { protectedMcp } from "../../../packages/tools-mcp/test/idp.js";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "https://karakuri.test";

describe("MCP OAuth through the API", () => {
  let idp: Awaited<ReturnType<typeof protectedMcp>>;
  let c: ReturnType<typeof createContainer>;
  let app: ReturnType<typeof createApp>;
  let cookie: string;
  let authSessions: MemoryAuthSessionStore;
  let logs: string[];
  let bodies: string[];

  beforeEach(async () => {
    idp = await protectedMcp();
    logs = [];
    bodies = [];
    const log = (m: string, x?: unknown) => void logs.push(`${m} ${JSON.stringify(x)}`);
    const logger = { debug: log, info: log, warn: log, error: log };
    const cfg: ServerConfig = {
      host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "debug", secretKey: Buffer.alloc(32, 7), publicUrls: [ORIGIN],
      oidc: { issuer: "https://idp.invalid", clientId: "k", clientSecret: "s", scopes: "openid", allowedEmails: ["me@example.com", "you@example.com"], sessionTtlMs: 3600_000, allowInsecure: false },
      webDir: "/nonexistent", localProviders: [],
    };
    authSessions = new MemoryAuthSessionStore();
    c = createContainer(cfg, { stores: createMemoryStores(), authSessions, logger });
    app = createApp({ ...c, logger, version: "test" });
    cookie = `${SESSION_COOKIE}=${(await authSessions.create({ sub: "me", email: "me@example.com" }, 3600_000)).token}`;
    expect((await send("POST", "/v1/tool-providers", { id: "acct", kind: "mcp-http", name: "経理", config: { url: idp.url, auth: "oauth" } })).status).toBe(201);
  });
  afterEach(async () => {
    await c.tools.delete("acct").catch(() => {});
    await idp.stop();
  });

  const send = async (method: string, path: string, body?: unknown, as = cookie) => {
    const r = await app.request(path, { method, headers: { cookie: as, origin: ORIGIN, host: "karakuri.test", "x-forwarded-proto": "https" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    bodies.push(await r.clone().text());
    return r;
  };
  const start = async () => ((await (await send("POST", "/v1/tool-providers/acct/login")).json()) as { url: string }).url;
  const back = (q: URLSearchParams, as?: string) => send("GET", `/oauth/callback?${q}`, undefined, as);

  it("logs in, lists the tools, logs out, and never shows a token", async () => {
    const url = await start();
    expect(new URL(url).searchParams.get("redirect_uri")).toBe(`${ORIGIN}/oauth/callback`);
    const q = idp.approve(url);

    // karakuri にログインしていなければ、先にログインさせる
    const anonymous = await back(q, "x=y");
    expect(anonymous.headers.get("location")).toMatch(/^\/auth\/login\?returnTo=/);

    const done = await back(q);
    expect(done.headers.get("location")).toBe("/settings/tools?login=ok&provider=acct");
    expect(done.headers.get("referrer-policy")).toBe("no-referrer");
    const view = async () => (await (await send("GET", "/v1/tool-providers/acct")).json()) as { login?: unknown; tools: { name: string }[] };
    expect(await view()).toMatchObject({ login: { state: "ok" }, tools: [{ name: "hello" }] });

    expect((await back(q)).headers.get("location")).toBe("/settings/tools?login=failed");
    await send("POST", "/v1/tool-providers/acct/refresh");
    await send("GET", "/v1/tool-providers");
    expect(await (await send("DELETE", "/v1/tool-providers/acct/login")).json()).toMatchObject({ login: { state: "none" }, tools: [{ name: "hello" }] });
    for (const text of [...bodies, ...logs]) expect(text).not.toMatch(/(at|rt)-[0-9a-f]{8}-/);
  });

  it("returns the result to the app when the app started the login", async () => {
    const r = await app.request("/v1/tool-providers/acct/login", {
      method: "POST",
      headers: { cookie, origin: ORIGIN, host: "karakuri.test", "x-forwarded-proto": "https", "content-type": "application/json" },
      body: JSON.stringify({ returnTo: "app" }),
    });
    const url = ((await r.json()) as { url: string }).url;
    const q = idp.approve(url);
    expect((await back(q)).headers.get("location")).toBe("app.karakuri.mobile:/tools-login?login=ok&provider=acct");
    // 一度使った state は、もうアプリには返さない
    expect((await back(q)).headers.get("location")).toBe("/settings/tools?login=failed");
    // Web から始めたものは、これまでどおり Web の画面へ
    expect((await back(idp.approve(await start()))).headers.get("location")).toBe("/settings/tools?login=ok&provider=acct");
  });

  it("removes the saved login with the provider or when the URL changes", async () => {
    await back(idp.approve(await start()));
    await send("PUT", "/v1/tool-providers/acct", { name: "経理", config: { url: `${idp.url}?other`, auth: "oauth" } });
    expect(await (await send("GET", "/v1/tool-providers/acct")).json()).toMatchObject({ login: { state: "none" } });
    await send("PUT", "/v1/tool-providers/acct", { name: "経理", config: { url: idp.url, auth: "oauth" } });
    await back(idp.approve(await start()));
    await send("DELETE", "/v1/tool-providers/acct");
    await send("POST", "/v1/tool-providers", { id: "acct", kind: "mcp-http", name: "経理", config: { url: idp.url, auth: "oauth" } });
    expect(await (await send("GET", "/v1/tool-providers/acct")).json()).toMatchObject({ login: { state: "none" } });
  });

  it("accepts the callback only from the user who started it", async () => {
    const other = `${SESSION_COOKIE}=${(await authSessions.create({ sub: "you", email: "you@example.com" }, 3600_000)).token}`;
    expect((await back(idp.approve(await start()), other)).headers.get("location")).toBe("/settings/tools?login=failed");
    const state = new URL(await start()).searchParams.get("state")!;
    expect((await back(new URLSearchParams({ state, error: "access_denied", error_description: "だます文" }))).headers.get("location")).toBe("/settings/tools?login=denied");
    expect(logs.join()).not.toContain("だます文");
  });

  it("serves prompts and logs, and refuses them where there are none", async () => {
    expect((await send("GET", "/v1/tool-providers/acct/prompts")).status).toBe(502);
    await back(idp.approve(await start()));
    expect(await (await send("GET", "/v1/tool-providers/acct")).json()).toMatchObject({ prompts: true, logs: true });
    expect(await (await send("GET", "/v1/tool-providers/acct/prompts")).json()).toEqual([]);
    expect((await send("POST", "/v1/tool-providers/acct/prompts/get", { name: "none" })).status).toBe(502);
    expect(await (await send("POST", "/v1/tool-providers/acct/prompts/complete", { name: "none", arg: "a", value: "" })).json()).toEqual([]);
    expect(await (await send("GET", "/v1/tool-providers/acct/logs")).json()).toEqual([]);
    await send("PUT", "/v1/tool-providers/acct", { enabled: false });
    expect((await send("GET", "/v1/tool-providers/acct/prompts")).status).toBe(400);
    await c.tools.registerSystem();
    const system = (await c.tools.list()).find((p) => p.system)!;
    expect((await send("GET", `/v1/tool-providers/${system.id}/prompts`)).status).toBe(400);
  });

  it("publishes the client metadata without a login", async () => {
    const r = await app.request("/oauth/client-metadata.json", { headers: { host: "karakuri.test", "x-forwarded-proto": "https" } });
    expect(await r.json()).toMatchObject({ client_id: `${ORIGIN}/oauth/client-metadata.json`, redirect_uris: [`${ORIGIN}/oauth/callback`], token_endpoint_auth_method: "none" });
  });

  it("requires a login and the same origin to start", async () => {
    expect((await send("POST", "/v1/tool-providers/acct/login", undefined, "x=y")).status).toBe(401);
    expect((await app.request("/v1/tool-providers/acct/login", { method: "POST", headers: { cookie, origin: "https://evil.example" } })).status).toBe(403);
  });
});
