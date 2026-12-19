// SaaS OIDC（Cloudflare Access の SaaS アプリなど）によるログイン。BFF 方式:
// サーバーがコードを交換し、ブラウザには HttpOnly のセッションクッキーだけを渡す。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as oidc from "openid-client";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import type { Logger } from "@karakuri/core";
import type { AuthSessionStore, AuthUser } from "./sessions.js";
import { isPersonalApiToken, MemoryApiTokenStore, type ApiTokenStore } from "./tokens.js";

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
  /** 公開 URL（複数可。先頭が正規）。リダイレクト URI と CSRF の Origin 確認に使う */
  publicUrls: string[];
  allowedEmails: string[];
  sessionTtlMs: number;
  /** ログイン中の一時クッキーに署名する鍵 */
  cookieSecret: string;
  /** テスト・ローカルの模擬 IdP 用（http の issuer を許す） */
  allowInsecure?: boolean;
}

export const SESSION_COOKIE = "krk_session";
const LOGIN_COOKIE = "krk_login";

export type AuthVariables = { user: AuthUser; authVia: "session" | "bearer" };

const NATIVE_CODE_TTL_MS = 120_000;
const MAX_NATIVE_CODES = 256;

interface PendingNativeCode {
  user: AuthUser & { email: string };
  codeChallenge: string;
  redirectUri: string;
  label: string;
  expiresAt: number;
}

class AuthRejected extends Error {}

export class OidcAuth {
  private configPromise?: Promise<oidc.Configuration>;
  private jwks?: JWTVerifyGetKey;
  private readonly nativeCodes = new Map<string, PendingNativeCode>();

  constructor(
    private readonly s: OidcSettings,
    private readonly sessions: AuthSessionStore,
    private readonly logger: Logger,
    private readonly tokens: ApiTokenStore = new MemoryApiTokenStore(),
  ) {}

  tokenStore(): ApiTokenStore {
    return this.tokens;
  }

  /** discovery は最初のログイン時に行い、失敗したら次回やり直す（IdP が一時的に落ちていても起動できる） */
  private config(): Promise<oidc.Configuration> {
    this.configPromise ??= oidc
      .discovery(new URL(this.s.issuer), this.s.clientId, this.s.clientSecret, undefined, this.s.allowInsecure ? { execute: [oidc.allowInsecureRequests] } : undefined)
      .catch((e) => {
        this.configPromise = undefined;
        throw e;
      });
    return this.configPromise;
  }

  /** リクエストを受けた公開オリジン（許可リストにあるもの）。cloudflared は X-Forwarded-Proto を付ける */
  originOf(c: Context): string {
    const proto = c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.replace(":", "");
    const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
    const origin = host ? `${proto}://${host}` : "";
    return this.s.publicUrls.find((u) => u === origin) ?? this.s.publicUrls[0]!;
  }

  /** ユーザーが今使っている公開 URL */
  publicOrigin(c: Context): string {
    return this.originOf(c);
  }

  private isAllowed(email: string | undefined): boolean {
    return !!email && this.s.allowedEmails.includes(email.toLowerCase());
  }

  private cookieOpts(c: Context) {
    return { httpOnly: true, secure: this.originOf(c).startsWith("https://"), sameSite: "Lax" as const, path: "/" };
  }

  // ── ルート ───────────────────────────────────────────

  routes() {
    const r = new Hono();

    r.get("/login", async (c) => {
      const config = await this.config();
      const returnTo = safeReturnTo(c.req.query("returnTo"));
      const redirectUri = `${this.originOf(c)}/auth/callback`;
      const verifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      await setSignedCookie(c, LOGIN_COOKIE, JSON.stringify({ state, nonce, verifier, returnTo, redirectUri }), this.s.cookieSecret, {
        ...this.cookieOpts(c),
        path: "/auth",
        maxAge: 600,
      });
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: this.s.scopes,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: "S256",
        state,
        nonce,
      });
      return c.redirect(url.href);
    });

    r.get("/callback", async (c) => {
      const raw = await getSignedCookie(c, this.s.cookieSecret, LOGIN_COOKIE);
      deleteCookie(c, LOGIN_COOKIE, { path: "/auth" });
      if (!raw) return c.text("ログインの有効期限が切れました。もう一度お試しください。", 400);
      const pending = JSON.parse(raw) as { state: string; nonce: string; verifier: string; returnTo: string; redirectUri: string };

      const err = c.req.query("error");
      if (err) return c.text(`ログインに失敗しました: ${err} ${c.req.query("error_description") ?? ""}`, 401);

      let claims: oidc.IDToken | undefined;
      try {
        const current = new URL(pending.redirectUri);
        current.search = new URL(c.req.url).search;
        const tokens = await oidc.authorizationCodeGrant(await this.config(), current, {
          pkceCodeVerifier: pending.verifier,
          expectedState: pending.state,
          expectedNonce: pending.nonce,
          idTokenExpected: true,
        });
        claims = tokens.claims();
      } catch (e) {
        this.logger.warn("oidc callback failed", { error: (e as Error).message });
        return c.text("ログインに失敗しました（トークン交換エラー）", 401);
      }
      const email = typeof claims?.email === "string" ? claims.email.toLowerCase() : undefined;
      if (!claims || !this.isAllowed(email)) {
        this.logger.warn("oidc login rejected", { email });
        return c.text(`このアカウント（${email ?? "メール不明"}）は許可されていません`, 403);
      }
      const { token } = await this.sessions.create(
        { sub: claims.sub, email, name: typeof claims.name === "string" ? claims.name : undefined },
        this.s.sessionTtlMs,
      );
      setCookie(c, SESSION_COOKIE, token, { ...this.cookieOpts(c), maxAge: Math.floor(this.s.sessionTtlMs / 1000) });
      this.logger.info("login", { email });
      return c.redirect(pending.returnTo);
    });

    r.post("/logout", async (c) => {
      if (!this.sameOrigin(c)) return c.json({ error: { code: "forbidden", message: "Origin が一致しません" } }, 403);
      const token = getCookie(c, SESSION_COOKIE);
      if (token) await this.sessions.delete(token);
      deleteCookie(c, SESSION_COOKIE, { path: "/" });
      return c.json({ ok: true });
    });

    r.get("/logged-out", (c) =>
      c.html(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>karakuri</title><style>body{font-family:system-ui,"Hiragino Sans",sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:#18181b}
@media(prefers-color-scheme:dark){body{background:#09090b;color:#f4f4f5}a{color:#f4f4f5}}a{display:inline-block;margin-top:1rem;padding:.5rem 1rem;border:1px solid #a1a1aa;border-radius:.5rem;text-decoration:none;color:inherit}</style>
<div style="text-align:center"><p>ログアウトしました。</p><a href="/auth/login">もう一度ログイン</a></div></html>`),
    );

    r.get("/me", async (c) => {
      const user = await this.userFromSession(c);
      return user ? c.json(user) : c.json({ error: { code: "unauthorized", message: "ログインしていません" } }, 401);
    });

    // ── RFC 8252 ネイティブアプリ向け PKCE OAuth ─────────
    // 発行の前に、必ず確認の画面を出す。細工したリンクを踏ませただけで、端末のアプリにトークンが渡らないようにするため
    r.get("/native/authorize", async (c) => {
      noStore(c);
      const req = parseNativeAuthorize((k) => c.req.query(k));
      if (typeof req === "string") return c.text(req, 400);
      const user = await this.userFromSession(c);
      if (!user) {
        const url = new URL(c.req.url);
        return c.redirect(`/auth/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
      }
      if (!user.email || !this.isAllowed(user.email)) return c.text("このアカウントは許可されていません", 403);
      return c.html(consentPage(req, user.email));
    });

    r.post("/native/authorize", async (c) => {
      noStore(c);
      if (!this.sameOrigin(c)) return c.text("Origin が一致しません", 403);
      const form = await c.req.parseBody();
      const field = (k: string) => (typeof form[k] === "string" ? (form[k] as string) : undefined);
      const req = parseNativeAuthorize(field);
      if (typeof req === "string") return c.text(req, 400);
      const user = await this.userFromSession(c);
      if (!user) return c.text("ログインの有効期限が切れました。アプリからもう一度お試しください。", 401);
      if (!user.email || !this.isAllowed(user.email)) return c.text("このアカウントは許可されていません", 403);

      const target = new URL(req.redirectUri);
      target.searchParams.set("state", req.state);
      if (field("decision") !== "approve") {
        target.searchParams.set("error", "access_denied");
        return c.redirect(target.href, 303);
      }

      const now = Date.now();
      this.purgeExpiredNativeCodes(now);
      if (this.nativeCodes.size >= MAX_NATIVE_CODES) {
        const oldest = this.nativeCodes.keys().next().value;
        if (oldest) this.nativeCodes.delete(oldest);
      }
      const code = randomBytes(32).toString("base64url");
      this.nativeCodes.set(code, {
        user: { ...user, email: user.email },
        codeChallenge: req.codeChallenge,
        redirectUri: req.redirectUri,
        label: req.label,
        expiresAt: now + NATIVE_CODE_TTL_MS,
      });
      target.searchParams.set("code", code);
      return c.redirect(target.href, 303);
    });

    r.post("/native/token", async (c) => {
      c.header("Cache-Control", "no-store");
      let payload: { code?: unknown; code_verifier?: unknown; label?: unknown };
      try {
        payload = (await c.req.json()) as { code?: unknown; code_verifier?: unknown; label?: unknown };
      } catch {
        return c.json({ error: { code: "invalid", message: "JSON として解釈できません" } }, 400);
      }
      const code = typeof payload.code === "string" ? payload.code.trim() : "";
      const verifier = typeof payload.code_verifier === "string" ? payload.code_verifier.trim() : "";
      if (!code || !verifier || verifier.length < 32 || verifier.length > 128) {
        return c.json({ error: { code: "invalid", message: "code と code_verifier が必要です" } }, 400);
      }

      const now = Date.now();
      this.purgeExpiredNativeCodes(now);
      const entry = this.nativeCodes.get(code);
      this.nativeCodes.delete(code); // 単発利用（失敗時も即破棄）
      if (!entry || entry.expiresAt < now) {
        return c.json({ error: { code: "unauthorized", message: "認証コードが無効または期限切れです" } }, 401);
      }

      const expected = createHash("sha256").update(verifier, "ascii").digest("base64url");
      if (!safeEqualAscii(expected, entry.codeChallenge)) {
        return c.json({ error: { code: "unauthorized", message: "PKCE 検証に失敗しました" } }, 401);
      }
      if (!this.isAllowed(entry.user.email)) {
        return c.json({ error: { code: "unauthorized", message: "このアカウントは許可されていません" } }, 403);
      }

      const customLabel = typeof payload.label === "string" ? payload.label.trim().slice(0, 100) : "";
      const { token, item } = await this.tokens.create(entry.user, customLabel || entry.label);
      this.logger.info("native pkce token issued", { email: entry.user.email, tokenId: item.id });
      return c.json({
        access_token: token,
        token_id: item.id,
        token_type: "Bearer",
        provider: "karakuri",
        user_id: entry.user.email,
        expires_at: 0,
      });
    });

    return r;
  }

  // ── 認証 ─────────────────────────────────────────────

  private async userFromSessionToken(token: string | undefined): Promise<AuthUser | null> {
    if (!token) return null;
    const s = await this.sessions.get(token);
    if (!s) return null;
    // 許可リストから外したら既存セッションも即無効
    if (!this.isAllowed(s.email)) return null;
    const now = Date.now();
    if (now - s.lastSeenAt > 60_000) await this.sessions.touch(token, now);
    return { sub: s.sub, email: s.email, name: s.name };
  }

  private async userFromSession(c: Context): Promise<AuthUser | null> {
    return this.userFromSessionToken(getCookie(c, SESSION_COOKIE));
  }

  /**
   * 個人用 API トークン（krk_...）または同じ IdP が発行した JWT を Bearer で受け付ける。
   */
  private async verifyBearerHeader(h: string | undefined): Promise<AuthUser | null> {
    if (!h?.toLowerCase().startsWith("bearer ")) return null;
    const raw = h.slice(7).trim();
    if (!raw) return null;

    if (isPersonalApiToken(raw) || raw.startsWith("krk_")) {
      const t = await this.tokens.verify(raw);
      if (!t) throw new AuthRejected("API トークンが無効です");
      if (!this.isAllowed(t.email)) throw new AuthRejected(`許可されていないユーザーです: ${t.email}`);
      if (!t.lastUsedAt || Date.now() - Date.parse(t.lastUsedAt) > 60_000) await this.tokens.touch(raw);
      return { sub: t.sub, email: t.email, ...(t.name ? { name: t.name } : {}) };
    }

    const config = await this.config();
    const meta = config.serverMetadata();
    if (!meta.jwks_uri) throw new AuthRejected("IdP に jwks_uri がありません");
    this.jwks ??= createRemoteJWKSet(new URL(meta.jwks_uri));
    try {
      const { payload } = await jwtVerify(raw, this.jwks, { issuer: meta.issuer, audience: this.s.clientId });
      const email = typeof payload.email === "string" ? payload.email.toLowerCase() : undefined;
      if (!this.isAllowed(email)) throw new AuthRejected(`許可されていないユーザーです: ${email ?? "メール不明"}`);
      return { sub: String(payload.sub), email };
    } catch (e) {
      if (e instanceof AuthRejected) throw e;
      throw new AuthRejected(`トークンが不正です: ${(e as Error).message}`);
    }
  }

  private async userFromBearer(c: Context): Promise<AuthUser | null> {
    return this.verifyBearerHeader(c.req.header("authorization"));
  }

  /** WebSocket Upgrade リクエストの認証（Bearer または セッション Cookie + Origin 検査） */
  async authenticateUpgrade(headers: {
    authorization?: string;
    cookie?: string;
    origin?: string;
  }): Promise<{ ok: true; user: AuthUser; authVia: "session" | "bearer" } | { ok: false; status: 401 | 403; message: string }> {
    try {
      const bearer = await this.verifyBearerHeader(headers.authorization);
      if (bearer) return { ok: true, user: bearer, authVia: "bearer" };
    } catch (e) {
      if (e instanceof AuthRejected) return { ok: false, status: 401, message: e.message };
      throw e;
    }

    const sessionToken = parseCookieValue(headers.cookie, SESSION_COOKIE);
    const user = await this.userFromSessionToken(sessionToken);
    if (!user) return { ok: false, status: 401, message: "ログインが必要です" };
    if (!headers.origin || !this.s.publicUrls.includes(headers.origin)) {
      return { ok: false, status: 403, message: "Origin が一致しません" };
    }
    return { ok: true, user, authVia: "session" };
  }

  /** クッキー認証で状態を変えるリクエストは、Origin が公開 URL と一致することを要求する（CSRF 対策） */
  private sameOrigin(c: Context): boolean {
    const origin = c.req.header("origin");
    return !!origin && this.s.publicUrls.includes(origin);
  }

  /** /v1/* 用。未認証なら 401 */
  apiMiddleware(): MiddlewareHandler<{ Variables: AuthVariables }> {
    return async (c, next) => {
      try {
        const bearer = await this.userFromBearer(c);
        if (bearer) {
          c.set("user", bearer);
          c.set("authVia", "bearer");
          return next();
        }
      } catch (e) {
        if (e instanceof AuthRejected) return c.json({ error: { code: "unauthorized", message: e.message } }, 401);
        throw e;
      }
      const user = await this.userFromSession(c);
      if (!user) return c.json({ error: { code: "unauthorized", message: "ログインが必要です" } }, 401);
      if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !this.sameOrigin(c)) {
        return c.json({ error: { code: "forbidden", message: "Origin が一致しません" } }, 403);
      }
      c.set("user", user);
      c.set("authVia", "session");
      return next();
    };
  }

  /** Web 画面用。未ログインならログインへリダイレクト */
  pageMiddleware(): MiddlewareHandler<{ Variables: AuthVariables }> {
    return async (c, next) => {
      const user = await this.userFromSession(c);
      if (user) {
        c.set("user", user);
        c.set("authVia", "session");
        return next();
      }
      const url = new URL(c.req.url);
      return c.redirect(`/auth/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
    };
  }

  private purgeExpiredNativeCodes(now: number) {
    for (const [k, v] of this.nativeCodes) {
      if (v.expiresAt <= now) this.nativeCodes.delete(k);
    }
  }

  startPurge(): NodeJS.Timeout {
    const t = setInterval(() => void this.sessions.purgeExpired(Date.now()), 60 * 60_000);
    t.unref();
    return t;
  }
}

export function safeReturnTo(v: string | undefined): string {
  if (!v || !v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\")) return "/";
  return v;
}

/** アプリ専用の戻り先（RFC 8252 の private-use URI scheme）。モバイルアプリ（docs/mobile-app.md の 6 章） */
export const NATIVE_APP_REDIRECT_URIS = ["app.karakuri.mobile:/oauth"];

export function isValidNativeRedirectUri(raw: string): boolean {
  if (NATIVE_APP_REDIRECT_URIS.includes(raw)) return true;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:") return false;
  if (u.username || u.password || u.search || u.hash) return false;
  if (u.hostname !== "127.0.0.1" && u.hostname !== "[::1]" && u.hostname !== "localhost") return false;
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return u.pathname === "/callback";
}

interface NativeAuthorizeRequest {
  codeChallenge: string;
  redirectUri: string;
  state: string;
  label: string;
}

/** 確かめた要求を返す。だめなら理由 */
function parseNativeAuthorize(get: (k: string) => string | undefined): NativeAuthorizeRequest | string {
  const codeChallenge = (get("code_challenge") ?? "").trim();
  const method = (get("code_challenge_method") ?? "").trim();
  const redirectUri = (get("redirect_uri") ?? "").trim();
  const state = (get("state") ?? "").trim();
  const label = (get("label") ?? "").trim().slice(0, 100) || "Karakuri Mobile";
  if (method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) return "PKCE code_challenge (S256) が不正です";
  if (!state || state.length > 256) return "state が不正です";
  if (!isValidNativeRedirectUri(redirectUri)) return "redirect_uri は、ループバック (/callback) か karakuri アプリの戻り先だけ許可されます";
  return { codeChallenge, redirectUri, state, label };
}

function noStore(c: Context) {
  c.header("Cache-Control", "no-store");
  // no-referrer にすると、確認の画面から送ったフォームの Origin が null になり、自分のサイトからの送信と確かめられない
  c.header("Referrer-Policy", "same-origin");
  // 確認の画面を、ほかのページに埋め込んで押させないようにする
  c.header("X-Frame-Options", "DENY");
  c.header("Content-Security-Policy", "frame-ancestors 'none'");
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** 端末の登録を確かめる画面 */
function consentPage(req: NativeAuthorizeRequest, email: string): string {
  const kind = NATIVE_APP_REDIRECT_URIS.includes(req.redirectUri) ? "karakuri アプリ" : "この端末で動くアプリ";
  const hidden = [
    ["code_challenge", req.codeChallenge],
    ["code_challenge_method", "S256"],
    ["redirect_uri", req.redirectUri],
    ["state", req.state],
    ["label", req.label],
  ]
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v!)}">`)
    .join("");
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>karakuri</title><style>body{font-family:system-ui,"Hiragino Sans",sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:1rem;box-sizing:border-box;color:#18181b}
@media(prefers-color-scheme:dark){body{background:#09090b;color:#f4f4f5}}main{max-width:26rem}h1{font-size:1.25rem}p{line-height:1.6}.note{font-size:.875rem;opacity:.75}
form{display:flex;gap:.75rem;margin-top:1.5rem}button{flex:1;padding:.75rem 1rem;border-radius:.5rem;font-size:1rem;border:1px solid #a1a1aa;background:transparent;color:inherit}button[value=approve]{background:#18181b;color:#fff;border-color:#18181b}
@media(prefers-color-scheme:dark){button[value=approve]{background:#f4f4f5;color:#18181b;border-color:#f4f4f5}}</style>
<main><h1>この端末を登録しますか</h1>
<p>${esc(kind)}「<strong>${esc(req.label)}</strong>」が、karakuri へのログインを求めています。登録すると、このアプリは <strong>${esc(email)}</strong> として karakuri を使えるようになります。</p>
<p class="note">自分でアプリからログインを始めたのでなければ、登録しないでください。登録した端末は、設定の「一般」のトークンの一覧から消せます。</p>
<form method="post" action="/auth/native/authorize">${hidden}<button name="decision" value="deny">やめる</button><button name="decision" value="approve">登録する</button></form></main></html>`;
}

function safeEqualAscii(a: string, b: string): boolean {
  const ab = Buffer.from(a, "ascii");
  const bb = Buffer.from(b, "ascii");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(trimmed.slice(eq + 1).trim());
      } catch {
        return trimmed.slice(eq + 1).trim();
      }
    }
  }
  return undefined;
}
