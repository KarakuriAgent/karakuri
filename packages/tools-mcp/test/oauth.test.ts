import type { AgentToolContext, ToolContext, ToolDriver, ToolProviderRuntime } from "@karakuri/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpHttpTools } from "../src/index.js";
import { withOfflineAccess } from "../src/oauth.js";
import { protectedMcp } from "./idp.js";

const ctx = { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: {}, agentSecret: async () => undefined } as ToolContext & AgentToolContext;
const signal = new AbortController().signal;
const REDIRECT = "http://127.0.0.1:8670/oauth/callback";

describe("mcp-http with OAuth", () => {
  let idp: Awaited<ReturnType<typeof protectedMcp>>;
  let d: ToolDriver;
  let secrets: Map<string, string>;
  let p: ToolProviderRuntime;
  const make = (config: Record<string, unknown>): ToolProviderRuntime => ({
    id: "x",
    name: "経理",
    config: d.parseConfig(config),
    secret: async (n) => secrets.get(n),
    setInternalSecret: async (n, v) => (v === undefined ? secrets.delete(n) : secrets.set(n, v), true),
  });

  beforeEach(async () => {
    idp = await protectedMcp();
    d = mcpHttpTools();
    secrets = new Map();
    p = make({ url: idp.url, auth: "oauth" });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await d.close!("x");
    await idp.stop();
  });

  const start = async (q = p) => (await d.login!.start(q, { redirectUrl: REDIRECT, userId: "me" })).url;
  const finish = (params: URLSearchParams, user = "me", q = p) => d.login!.finish(params, user, async () => q);
  const login = async () => finish(idp.approve(await start()));
  const call = async (q = p) => {
    // つなぐところでの失敗は例外。本体の ToolRunner が、同じ文の結果にする
    const r = await d.execute(q, "hello", {}, ctx).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: e.message }] }));
    return { isError: !!r.isError, text: (r.content[0] as { text: string }).text };
  };
  const stored = () => JSON.parse(secrets.get("oauth")!);

  it("registers itself, logs in with PKCE, and uses the token", async () => {
    expect(await d.login!.status(p)).toEqual({ state: "none" });
    await expect(d.discover(p, signal)).rejects.toThrow("ログインが必要です");
    expect((await call()).text).toContain("ログインが必要です。操作は実行されていません");

    const url = new URL(await start());
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "dcr-1", redirect_uri: REDIRECT, code_challenge_method: "S256", scope: "read", resource: idp.url });
    expect(secrets.has("oauth")).toBe(false);
    expect(await finish(idp.approve(url.href))).toEqual({ providerId: "x" });
    expect(await d.login!.status(p)).toEqual({ state: "ok" });
    expect((await d.discover(p, signal)).map((t) => t.name)).toEqual(["hello"]);
    expect(await call()).toMatchObject({ isError: false, text: expect.stringContaining("こんにちは") });

    await d.login!.logout(p);
    expect(secrets.size).toBe(0);
  });

  it("refreshes once for calls refused at the same time, without running anything twice", async () => {
    await login();
    await d.discover(p, signal);
    idp.expireAccess();
    idp.state.tokenDelayMs = 50;
    const got = await Promise.all([call(), call(), call(), call()]);
    expect(got.every((x) => !x.isError)).toBe(true);
    expect(idp.state.grants.filter((g) => g.grant_type === "refresh_token")).toHaveLength(1);
    expect(idp.state.ran).toBe(4);
    expect(idp.state.registered).toHaveLength(1);
  });

  it("keeps the login when the refresh cannot be reached, and asks for a login when it is refused", async () => {
    await login();
    const before = secrets.get("oauth");
    idp.expireAccess();
    idp.state.token = "down";
    const down = await call();
    expect(down).toMatchObject({ isError: true, text: expect.stringContaining("時間をおいて") });
    expect(secrets.get("oauth")).toBe(before);
    idp.state.token = "ok";
    expect((await call()).isError).toBe(false);

    idp.expireAccess();
    idp.state.token = "refuse";
    const refused = await call();
    expect(refused.text).toContain("ログインが必要です");
    expect(refused.text).not.toContain("secret details");
    expect(await d.login!.status(p)).toEqual({ state: "required" });
    expect(secrets.get("oauth")).not.toContain("at-");
    // 実行中に、登録し直しや認可のやり直しをしない
    expect(idp.state.registered).toHaveLength(1);
    const n = idp.state.grants.length;
    await call();
    expect(idp.state.grants).toHaveLength(n);
  });

  it("does not write back a refreshed token after a logout", async () => {
    await login();
    idp.expireAccess();
    idp.state.tokenDelayMs = 100;
    const running = call();
    await vi.waitFor(() => expect(idp.state.grants.some((g) => g.grant_type === "refresh_token")).toBe(true));
    await d.login!.logout(p);
    expect((await running).isError).toBe(true);
    expect(secrets.size).toBe(0);
  });

  it("refuses a reused, expired, foreign, or mismatched callback and keeps the current login", async () => {
    const used = idp.approve(await start());
    await finish(used);
    const before = secrets.get("oauth");
    expect(await finish(used)).toBeUndefined();
    expect(await finish(new URLSearchParams({ state: "unknown", code: "x" }))).toBeUndefined();

    await expect(finish(idp.approve(await start()), "someone-else")).rejects.toMatchObject({ details: { login: "failed" } });
    const mixed = idp.approve(await start());
    mixed.set("iss", "https://evil.example");
    await expect(finish(mixed)).rejects.toMatchObject({ details: { login: "failed" } });
    const noIss = idp.approve(await start());
    noIss.delete("iss");
    await expect(finish(noIss)).rejects.toMatchObject({ details: { login: "failed" } });
    const denied = new URLSearchParams({ state: new URL(await start()).searchParams.get("state")!, error: "access_denied", error_description: "<b>だます文</b>" });
    await expect(finish(denied)).rejects.toMatchObject({ message: "許可されませんでした", details: { login: "denied" } });

    const late = idp.approve(await start());
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    await expect(finish(late)).rejects.toMatchObject({ details: { login: "expired" } });
    vi.useRealTimers();

    expect(secrets.get("oauth")).toBe(before);
    expect((await call()).isError).toBe(false);
  });

  it("never sends the token to another URL", async () => {
    await login();
    await d.close!("x");
    const other = await protectedMcp();
    try {
      const q = make({ url: other.url, auth: "oauth" });
      expect(await d.login!.status(q)).toEqual({ state: "none" });
      expect((await call(q)).text).toContain("ログインが必要です");
      expect(other.state.bearers.filter(Boolean)).toEqual([]);

      const pending = idp.approve(await start());
      await expect(finish(pending, "me", q)).rejects.toThrow("設定が変わりました");
    } finally {
      await other.stop();
    }
  });

  it("uses a given client, and keeps its secret out of the saved login", async () => {
    secrets.set("clientSecret", "given-secret");
    p = make({ url: idp.url, auth: "oauth", clientId: "given", scope: "read write" });
    const url = new URL(await start());
    expect(url.searchParams.get("client_id")).toBe("given");
    expect(url.searchParams.get("scope")).toBe("read write");
    await finish(idp.approve(url.href));
    expect(idp.state.registered).toEqual([]);
    const basic = `Basic ${Buffer.from("given:given-secret").toString("base64")}`;
    expect(idp.state.grants[0]!.authorization).toBe(basic);
    expect(secrets.get("oauth")).not.toContain("given-secret");
    idp.expireAccess();
    expect((await call()).isError).toBe(false);
    expect(idp.state.grants[1]).toMatchObject({ grant_type: "refresh_token", authorization: basic });
  });

  it("falls back to the metadata URL only on https, otherwise asks for a client ID", async () => {
    idp.state.dcr = false;
    await expect(start()).rejects.toThrow(`クライアント ID を入力してください。戻り先の URL には ${REDIRECT} を登録`);
    idp.state.cimd = true;
    await expect(start()).rejects.toThrow("クライアント ID を入力してください");
    const { url } = await d.login!.start(p, { redirectUrl: "https://karakuri.test/oauth/callback", userId: "me" });
    expect(new URL(url).searchParams.get("client_id")).toBe("https://karakuri.test/oauth/client-metadata.json");
    idp.state.dcr = true;
    const again = await d.login!.start(p, { redirectUrl: "https://karakuri.test/oauth/callback", userId: "me" });
    expect(new URL(again.url).searchParams.get("client_id")).toBe("dcr-1");
  });

  it("reports missing permission without starting a new login", async () => {
    await login();
    expect((await call()).isError).toBe(false);
    idp.state.forbidden = true;
    expect(await call()).toMatchObject({ isError: true, text: expect.stringContaining("権限がありません") });
    expect(await call()).toMatchObject({ isError: true, text: expect.stringContaining("権限がありません") });
    expect(idp.state.grants).toHaveLength(1);
    expect(await d.login!.status(p)).toEqual({ state: "ok" });
  });

  it("logs in with only a key, keeps the token in memory, and renews it", async () => {
    expect(() => make({ url: idp.url, auth: "client" })).toThrow("クライアント ID");
    secrets.set("clientSecret", "machine-secret");
    p = make({ url: idp.url, auth: "client", clientId: "machine" });
    expect(await d.login!.status(p)).toBeUndefined();
    expect((await call()).isError).toBe(false);
    expect(stored()).toEqual({ url: idp.url, clientId: "machine", issuer: idp.origin });
    idp.expireAccess();
    expect((await Promise.all([call(), call()])).every((x) => !x.isError)).toBe(true);
    expect(idp.state.grants.map((g) => g.grant_type)).toEqual(["client_credentials", "client_credentials"]);

    // 認可サーバーがすり替わったら、鍵を送らない
    await d.close!("x");
    secrets.set("oauth", JSON.stringify({ url: idp.url, clientId: "machine", issuer: "https://first.example" }));
    expect((await call()).isError).toBe(true);
    expect(idp.state.grants).toHaveLength(2);
  });
});

describe("withOfflineAccess", () => {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth?client_id=c&state=s");
  it("Google には、更新用のトークンを渡すよう頼む", () => {
    const next = withOfflineAccess(url, "https://accounts.google.com");
    expect(next.searchParams.get("access_type")).toBe("offline");
    expect(next.searchParams.get("prompt")).toBe("consent");
    expect(next.searchParams.get("state")).toBe("s");
    expect(url.searchParams.has("access_type")).toBe(false);
  });
  it("ほかの認可サーバーには足さない", () => {
    expect(withOfflineAccess(new URL("https://idp.example/auth?x=1"), "https://idp.example").href).toBe("https://idp.example/auth?x=1");
    expect(withOfflineAccess(new URL("https://idp.example/auth"), undefined).href).toBe("https://idp.example/auth");
  });
});
