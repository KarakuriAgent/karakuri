// 開発・テスト専用の模擬 OIDC プロバイダー。/authorize は確認なしで即ログインさせる。
// 本番では絶対に使わない（karakuri 本体からは import しない）。
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";

export interface MockIdpOptions {
  issuer: string; // 例 http://127.0.0.1:8699
  clientId: string;
  clientSecret?: string;
  email: string;
  name?: string;
}

export interface MockIdp {
  app: Hono;
  /** 同じ鍵で任意のトークンを発行する（Bearer のテスト用） */
  signIdToken(claims: Record<string, unknown>, opts?: { aud?: string; exp?: string }): Promise<string>;
  setEmail(email: string): void;
}

export async function createMockIdp(o: MockIdpOptions): Promise<MockIdp> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "mock-1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { redirectUri: string; nonce?: string; challenge?: string; email: string }>();
  let email = o.email;

  const sign = (key: CryptoKey, claims: Record<string, unknown>, opts: { aud?: string; exp?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "mock-1" })
      .setIssuer(o.issuer)
      .setAudience(opts.aud ?? o.clientId)
      .setSubject(String(claims.sub ?? "mock-user"))
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "5m")
      .sign(key);

  const app = new Hono();
  app.get("/.well-known/openid-configuration", (c) =>
    c.json({
      issuer: o.issuer,
      authorization_endpoint: `${o.issuer}/authorize`,
      token_endpoint: `${o.issuer}/token`,
      jwks_uri: `${o.issuer}/jwks`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
    }),
  );
  app.get("/jwks", (c) => c.json({ keys: [jwk] }));
  app.get("/authorize", (c) => {
    const q = c.req.query();
    if (q.client_id !== o.clientId) return c.text("unknown client", 400);
    const code = randomBytes(16).toString("hex");
    codes.set(code, { redirectUri: q.redirect_uri!, nonce: q.nonce, challenge: q.code_challenge, email });
    const u = new URL(q.redirect_uri!);
    u.searchParams.set("code", code);
    if (q.state) u.searchParams.set("state", q.state);
    return c.redirect(u.href);
  });
  app.post("/token", async (c) => {
    const form = await c.req.parseBody();
    const entry = codes.get(String(form.code));
    codes.delete(String(form.code));
    if (!entry || entry.redirectUri !== form.redirect_uri) return c.json({ error: "invalid_grant" }, 400);
    if (entry.challenge) {
      const calc = createHash("sha256").update(String(form.code_verifier)).digest("base64url");
      if (calc !== entry.challenge) return c.json({ error: "invalid_grant", error_description: "pkce" }, 400);
    }
    const idToken = await sign(privateKey, { sub: `mock|${entry.email}`, email: entry.email, name: o.name ?? "Mock User", nonce: entry.nonce });
    return c.json({ access_token: idToken, id_token: idToken, token_type: "Bearer", expires_in: 300 });
  });

  return { app, signIdToken: (claims, opts) => sign(privateKey, claims, opts), setEmail: (e) => (email = e) };
}
