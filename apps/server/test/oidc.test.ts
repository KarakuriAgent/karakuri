import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve, type ServerType } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { createMemoryStores } from "@karakuri/store-memory";
import { createApp } from "../src/app.js";
import { createContainer } from "../src/container.js";
import { isValidNativeRedirectUri, safeReturnTo, SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { createMockIdp, type MockIdp } from "../src/dev/mock-idp.js";
import type { ServerConfig } from "../src/config.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };
const ORIGIN = "https://karakuri.test";
const CLIENT_ID = "karakuri-test";

let server: ServerType;
let idp: MockIdp;
let issuer: string;

beforeAll(async () => {
  let handler: (req: Request) => Response | Promise<Response> = () => new Response("starting", { status: 503 });
  server = serve({ fetch: (req) => handler(req), hostname: "127.0.0.1", port: 0 });
  await new Promise((r) => server.once("listening", r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  idp = await createMockIdp({ issuer, clientId: CLIENT_ID, clientSecret: "s3cret", email: "me@example.com" });
  handler = idp.app.fetch;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function setup() {
  const cfg: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir: "/nonexistent",
    dbPath: ":memory:",
    logLevel: "error",
    secretKey: Buffer.alloc(32, 7),
    publicUrls: [ORIGIN, "http://localhost:5173"],
    oidc: { issuer, clientId: CLIENT_ID, clientSecret: "s3cret", scopes: "openid email profile", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
    webDir: "/nonexistent",
    localProviders: [],
  };
  const c = createContainer(cfg, { stores: createMemoryStores(), authSessions: new MemoryAuthSessionStore(), logger: silent });
  return createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
}

const cookiesOf = (res: Response) =>
  Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(";")[0]!.split("=") as [string, string]));

/** /auth/login → IdP → /auth/callback を辿って、セッションクッキーを得る */
async function loginFlow(app: ReturnType<typeof setup>, opts: { returnTo?: string; host?: string } = {}) {
  const headers: Record<string, string> = opts.host ? { host: opts.host } : { host: "karakuri.test", "x-forwarded-proto": "https" };
  const r1 = await app.request(`/auth/login?returnTo=${encodeURIComponent(opts.returnTo ?? "/c/abc")}`, { headers });
  expect(r1.status).toBe(302);
  const authorizeUrl = new URL(r1.headers.get("location")!);
  const loginCookie = cookiesOf(r1).krk_login!;
  const r2 = await fetch(authorizeUrl, { redirect: "manual" });
  const callback = new URL(r2.headers.get("location")!);
  const r3 = await app.request(callback.pathname + callback.search, { headers: { ...headers, cookie: `krk_login=${loginCookie}` } });
  return { authorizeUrl, callback, r3, session: cookiesOf(r3)[SESSION_COOKIE] };
}

/** 確認の画面で「登録する」か「やめる」を押す（画面の hidden の値をそのまま送る） */
async function decide(app: ReturnType<typeof setup>, authorizePath: string, headers: Record<string, string>, decision: "approve" | "deny" = "approve") {
  const page = await app.request(authorizePath, { headers });
  expect(page.status).toBe(200);
  const html = await page.text();
  const form = new URLSearchParams();
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) form.set(m[1]!, m[2]!.replace(/&amp;/g, "&").replace(/&quot;/g, '"'));
  form.set("decision", decision);
  return app.request("/auth/native/authorize", {
    method: "POST",
    headers: { ...headers, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

describe("SaaS OIDC login", () => {
  it("logs in via authorization code + PKCE and gets a session cookie", async () => {
    const app = setup();
    const { authorizeUrl, callback, r3, session } = await loginFlow(app);
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(callback.origin).toBe(ORIGIN);
    expect(r3.status).toBe(302);
    expect(r3.headers.get("location")).toBe("/c/abc");
    expect(r3.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(r3.headers.get("set-cookie")).toMatch(/Secure/i);
    expect(session).toBeTruthy();

    const me = await app.request("/v1/me", { headers: { cookie: `${SESSION_COOKIE}=${session}` } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: "me@example.com", via: "session" });

    const out = await app.request("/auth/logout", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${session}`, origin: ORIGIN } });
    expect(out.status).toBe(200);
    expect((await app.request("/v1/me", { headers: { cookie: `${SESSION_COOKIE}=${session}` } })).status).toBe(401);
  });

  it("uses the request's public origin for the redirect URI (dev server)", async () => {
    const app = setup();
    const { authorizeUrl, session } = await loginFlow(app, { host: "localhost:5173" });
    expect(authorizeUrl.searchParams.get("redirect_uri")).toBe("http://localhost:5173/auth/callback");
    expect(session).toBeTruthy();
  });

  it("rejects users not in the allowlist", async () => {
    const app = setup();
    idp.setEmail("intruder@example.com");
    try {
      const { r3, session } = await loginFlow(app);
      expect(r3.status).toBe(403);
      expect(session).toBeUndefined();
    } finally {
      idp.setEmail("me@example.com");
    }
  });

  it("rejects a callback without the login cookie or with a tampered state", async () => {
    const app = setup();
    const r1 = await app.request("/auth/login", { headers: { host: "karakuri.test", "x-forwarded-proto": "https" } });
    const loginCookie = cookiesOf(r1).krk_login!;
    const r2 = await fetch(new URL(r1.headers.get("location")!), { redirect: "manual" });
    const cb = new URL(r2.headers.get("location")!);
    expect((await app.request(cb.pathname + cb.search)).status).toBe(400);
    cb.searchParams.set("state", "tampered");
    expect((await app.request(cb.pathname + cb.search, { headers: { cookie: `krk_login=${loginCookie}` } })).status).toBe(401);
  });

  it("accepts IdP-issued JWTs as Bearer (for future native clients)", async () => {
    const app = setup();
    const ok = await idp.signIdToken({ sub: "u", email: "me@example.com" });
    const r = await app.request("/v1/me", { headers: { authorization: `Bearer ${ok}` } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ via: "bearer" });
    for (const bad of [
      await idp.signIdToken({ sub: "u", email: "me@example.com" }, { aud: "other-client" }),
      await idp.signIdToken({ sub: "u", email: "intruder@example.com" }),
      await idp.signIdToken({ sub: "u", email: "me@example.com" }, { exp: "-1m" }),
      "not-a-jwt",
    ]) {
      expect((await app.request("/v1/me", { headers: { authorization: `Bearer ${bad}` } })).status).toBe(401);
    }
  });

  it("only allows local returnTo paths", () => {
    expect(safeReturnTo("/settings")).toBe("/settings");
    expect(safeReturnTo("//evil.com")).toBe("/");
    expect(safeReturnTo("https://evil.com")).toBe("/");
    expect(safeReturnTo("/\\evil.com")).toBe("/");
    expect(safeReturnTo(undefined)).toBe("/");
  });

  it("supports RFC 8252 native PKCE login and token revocation", async () => {
    const app = setup();
    const headers = { host: "karakuri.test", "x-forwarded-proto": "https" };
    const verifier = "v".repeat(48);
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const redirectUri = "http://127.0.0.1:49152/callback";
    const state = "st-native-123";
    const authorizePath =
      `/auth/native/authorize?code_challenge=${encodeURIComponent(challenge)}` +
      `&code_challenge_method=S256&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&state=${encodeURIComponent(state)}&label=${encodeURIComponent("Pixel 9")}`;

    // 1. Unauthenticated request redirects to /auth/login preserving returnTo
    const r0 = await app.request(authorizePath, { headers });
    expect(r0.status).toBe(302);
    const loginLoc = r0.headers.get("location")!;
    expect(loginLoc.startsWith("/auth/login?returnTo=")).toBe(true);

    // 2. Complete standard OIDC login flow using that returnTo
    const r1 = await app.request(loginLoc, { headers });
    expect(r1.status).toBe(302);
    const loginCookie = cookiesOf(r1).krk_login!;
    const r2 = await fetch(new URL(r1.headers.get("location")!), { redirect: "manual" });
    const cb = new URL(r2.headers.get("location")!);
    const r3 = await app.request(cb.pathname + cb.search, { headers: { ...headers, cookie: `krk_login=${loginCookie}` } });
    expect(r3.status).toBe(302);
    expect(r3.headers.get("location")).toBe(authorizePath);
    const session = cookiesOf(r3)[SESSION_COOKIE]!;
    expect(session).toBeTruthy();

    // 3. Returning to /auth/native/authorize shows the consent page; approving issues a one-time code
    const r4 = await decide(app, authorizePath, { ...headers, cookie: `${SESSION_COOKIE}=${session}` });
    expect(r4.status).toBe(303);
    const loopback = new URL(r4.headers.get("location")!);
    expect(loopback.origin + loopback.pathname).toBe(redirectUri);
    expect(loopback.searchParams.get("state")).toBe(state);
    const code = loopback.searchParams.get("code")!;
    expect(code.length).toBeGreaterThan(20);

    // 4. Exchange code + code_verifier for a krk_... token
    const r5 = await app.request("/auth/native/token", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier }),
    });
    expect(r5.status).toBe(200);
    const tok = (await r5.json()) as { access_token: string; token_id: string; provider: string; user_id: string };
    expect(tok.access_token.startsWith("krk_")).toBe(true);
    expect(tok.token_id.startsWith("tok_")).toBe(true);
    expect(tok.provider).toBe("karakuri");
    expect(tok.user_id).toBe("me@example.com");

    // 5. Replaying the same code fails
    const replay = await app.request("/auth/native/token", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier }),
    });
    expect(replay.status).toBe(401);

    // 6. Issued Bearer token authenticates /v1/me and can revoke itself on logout
    const me = await app.request("/v1/me", { headers: { authorization: `Bearer ${tok.access_token}` } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: "me@example.com", via: "bearer" });

    const del = await app.request(`/v1/tokens/${tok.token_id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${tok.access_token}` },
    });
    expect(del.status).toBe(204);
    expect((await app.request("/v1/me", { headers: { authorization: `Bearer ${tok.access_token}` } })).status).toBe(401);
  });

  it("rejects invalid native PKCE redirect URIs and wrong code_verifier", async () => {
    expect(isValidNativeRedirectUri("http://127.0.0.1:49152/callback")).toBe(true);
    expect(isValidNativeRedirectUri("http://[::1]:49152/callback")).toBe(true);
    expect(isValidNativeRedirectUri("https://evil.example/callback")).toBe(false);
    expect(isValidNativeRedirectUri("http://127.0.0.1/callback")).toBe(false);
    expect(isValidNativeRedirectUri("http://127.0.0.1:49152/other")).toBe(false);
    expect(isValidNativeRedirectUri("http://127.0.0.1:49152/callback?foo=1")).toBe(false);

    const app = setup();
    const { session } = await loginFlow(app);
    const headers = { host: "karakuri.test", "x-forwarded-proto": "https", cookie: `${SESSION_COOKIE}=${session}` };
    const verifier = "a".repeat(48);
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");

    const badRedirect = await app.request(
      `/auth/native/authorize?code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent("https://evil.example/callback")}&state=s1`,
      { headers },
    );
    expect(badRedirect.status).toBe(400);

    const okAuth = await decide(
      app,
      `/auth/native/authorize?code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent("http://127.0.0.1:49152/callback")}&state=s1`,
      headers,
    );
    expect(okAuth.status).toBe(303);
    const code = new URL(okAuth.headers.get("location")!).searchParams.get("code")!;

    // Wrong verifier fails and consumes the one-time code
    const badVerify = await app.request("/auth/native/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: "b".repeat(48) }),
    });
    expect(badVerify.status).toBe(401);

    const retryGood = await app.request("/auth/native/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier }),
    });
    expect(retryGood.status).toBe(401);
  });

  it("asks before issuing a code, and the app's own redirect URI works", async () => {
    expect(isValidNativeRedirectUri("app.karakuri.mobile:/oauth")).toBe(true);
    expect(isValidNativeRedirectUri("app.karakuri.mobile:/oauth?x=1")).toBe(false);
    expect(isValidNativeRedirectUri("app.evil:/oauth")).toBe(false);

    const app = setup();
    const { session } = await loginFlow(app);
    const headers = { host: "karakuri.test", "x-forwarded-proto": "https", cookie: `${SESSION_COOKIE}=${session}` };
    const verifier = "c".repeat(48);
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const path = (label: string) =>
      `/auth/native/authorize?code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent("app.karakuri.mobile:/oauth")}&state=s2&label=${encodeURIComponent(label)}`;

    // GET only shows the page: no code, not framable, label escaped
    const page = await app.request(path("<b>Pixel</b>"), { headers });
    expect(page.status).toBe(200);
    expect(page.headers.get("location")).toBeNull();
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    // no-referrer だと、ブラウザはこの画面からのフォームの Origin を null にする
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    const html = await page.text();
    expect(html).toContain("&lt;b&gt;Pixel&lt;/b&gt;");
    expect(html).not.toContain("<b>Pixel</b>");
    expect(html).toContain("me@example.com");

    // A POST from another origin (or without Origin) is refused
    const form = new URLSearchParams({ code_challenge: challenge, code_challenge_method: "S256", redirect_uri: "app.karakuri.mobile:/oauth", state: "s2", label: "x", decision: "approve" });
    const cross = await app.request("/auth/native/authorize", { method: "POST", headers: { ...headers, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    expect(cross.status).toBe(403);
    const noOrigin = await app.request("/auth/native/authorize", { method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    expect(noOrigin.status).toBe(403);

    // Declining returns access_denied without a code
    const denied = await decide(app, path("Pixel 9"), headers, "deny");
    expect(denied.status).toBe(303);
    const back = new URL(denied.headers.get("location")!);
    expect(back.protocol).toBe("app.karakuri.mobile:");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("s2");
    expect(back.searchParams.get("code")).toBeNull();

    // Approving returns to the app's scheme with a code that exchanges for a token
    const ok = await decide(app, path("Pixel 9"), headers);
    const ret = new URL(ok.headers.get("location")!);
    expect(ret.href.startsWith("app.karakuri.mobile:/oauth?")).toBe(true);
    const tok = await app.request("/auth/native/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: ret.searchParams.get("code"), code_verifier: verifier }),
    });
    expect(tok.status).toBe(200);
    const listed = await app.request("/v1/tokens", { headers });
    expect(((await listed.json()) as { tokens: { label: string }[] }).tokens.map((t) => t.label)).toContain("Pixel 9");
  });

  it("needs a session to approve", async () => {
    const app = setup();
    const verifier = "d".repeat(48);
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const form = new URLSearchParams({ code_challenge: challenge, code_challenge_method: "S256", redirect_uri: "app.karakuri.mobile:/oauth", state: "s3", decision: "approve" });
    const r = await app.request("/auth/native/authorize", { method: "POST", headers: { host: "karakuri.test", "x-forwarded-proto": "https", origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    expect(r.status).toBe(401);
  });
});
