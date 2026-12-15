import { describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { Hono } from "hono";
import { authMiddleware, BearerTokenAuthenticator, CloudflareAccessAuthenticator } from "../src/auth.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };
const TEAM = "example.cloudflareaccess.com";
const AUD = "aud-123";

async function setup(opts: { allowedEmails?: string[]; allowedServiceTokens?: string[] } = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const cf = new CloudflareAccessAuthenticator(
    { teamDomain: TEAM, audiences: [AUD], allowedEmails: opts.allowedEmails ?? [], allowedServiceTokens: opts.allowedServiceTokens ?? [] },
    createLocalJWKSet({ keys: [jwk] }),
  );
  const app = new Hono<{ Variables: { principal: any } }>();
  app.use("*", authMiddleware([cf, new BearerTokenAuthenticator("tok")], { disabled: false, logger: silent }));
  app.get("/me", (c) => c.json(c.get("principal")));
  const sign = (claims: Record<string, unknown>, o: { aud?: string; iss?: string; exp?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(o.iss ?? `https://${TEAM}`)
      .setAudience(o.aud ?? AUD)
      .setIssuedAt()
      .setExpirationTime(o.exp ?? "5m")
      .sign(privateKey);
  return { app, sign };
}

describe("auth", () => {
  it("accepts a valid Cloudflare Access user JWT (header or cookie)", async () => {
    const { app, sign } = await setup({ allowedEmails: ["me@example.com"] });
    const jwt = await sign({ email: "Me@Example.com" });
    const r1 = await app.request("/me", { headers: { "cf-access-jwt-assertion": jwt } });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ kind: "cf-user", email: "me@example.com" });
    const r2 = await app.request("/me", { headers: { cookie: `CF_Authorization=${jwt}` } });
    expect(r2.status).toBe(200);
  });

  it("rejects wrong audience, issuer, email and expired tokens", async () => {
    const { app, sign } = await setup({ allowedEmails: ["me@example.com"] });
    for (const jwt of [
      await sign({ email: "me@example.com" }, { aud: "other" }),
      await sign({ email: "me@example.com" }, { iss: "https://evil.cloudflareaccess.com" }),
      await sign({ email: "someone@example.com" }),
      await sign({ email: "me@example.com" }, { exp: "-1m" }),
    ]) {
      expect((await app.request("/me", { headers: { "cf-access-jwt-assertion": jwt } })).status).toBe(401);
    }
  });

  it("accepts allowed service tokens", async () => {
    const { app, sign } = await setup({ allowedServiceTokens: ["client-1.access"] });
    const ok = await app.request("/me", { headers: { "cf-access-jwt-assertion": await sign({ common_name: "client-1.access" }) } });
    expect(await ok.json()).toMatchObject({ kind: "cf-service" });
    const ng = await app.request("/me", { headers: { "cf-access-jwt-assertion": await sign({ common_name: "client-2.access" }) } });
    expect(ng.status).toBe(401);
  });

  it("falls back to bearer token, never trusts plain requests", async () => {
    const { app } = await setup();
    expect((await app.request("/me", { headers: { authorization: "Bearer tok" } })).status).toBe(200);
    expect((await app.request("/me", { headers: { authorization: "Bearer bad" } })).status).toBe(401);
    expect((await app.request("/me")).status).toBe(401);
  });
});
