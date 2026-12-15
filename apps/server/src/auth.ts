// 認証は「Authenticator の連鎖」として差し替え可能にしておく
import { timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Logger } from "@karakuri/core";

export interface Principal {
  kind: "cf-user" | "cf-service" | "token" | "anonymous";
  subject: string;
  email?: string;
}

export class AuthError extends Error {}

export interface Authenticator {
  readonly name: string;
  /** 該当する資格情報が無ければ null。あるのに不正なら AuthError を投げる */
  authenticate(headers: Headers, cookie: (name: string) => string | undefined): Promise<Principal | null>;
}

/**
 * Cloudflare Access が付ける JWT（Cf-Access-Jwt-Assertion ヘッダー / CF_Authorization クッキー）を検証する。
 * ブラウザは Access のログインを経由し、CLI などは Service Token（CF-Access-Client-Id/Secret）で通す。
 */
export class CloudflareAccessAuthenticator implements Authenticator {
  readonly name = "cloudflare-access";
  private readonly jwks: JWTVerifyGetKey;

  constructor(
    private readonly opts: { teamDomain: string; audiences: string[]; allowedEmails: string[]; allowedServiceTokens: string[] },
    jwks?: JWTVerifyGetKey,
  ) {
    this.jwks = jwks ?? createRemoteJWKSet(new URL(`https://${opts.teamDomain}/cdn-cgi/access/certs`));
  }

  async authenticate(headers: Headers, cookie: (name: string) => string | undefined): Promise<Principal | null> {
    const token = headers.get("cf-access-jwt-assertion") ?? cookie("CF_Authorization");
    if (!token) return null;
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.jwks, { issuer: `https://${this.opts.teamDomain}`, audience: this.opts.audiences }));
    } catch (e) {
      throw new AuthError(`Cloudflare Access の JWT が不正です: ${(e as Error).message}`);
    }
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : undefined;
    if (email) {
      if (this.opts.allowedEmails.length && !this.opts.allowedEmails.includes(email)) throw new AuthError(`許可されていないユーザーです: ${email}`);
      return { kind: "cf-user", subject: email, email };
    }
    // Service Token の JWT は email を持たず common_name に Client ID が入る
    const cn = typeof payload.common_name === "string" ? payload.common_name : undefined;
    if (cn) {
      if (this.opts.allowedServiceTokens.length && !this.opts.allowedServiceTokens.includes(cn)) throw new AuthError(`許可されていない Service Token です`);
      return { kind: "cf-service", subject: cn };
    }
    throw new AuthError("JWT に email も common_name もありません");
  }
}

/** Authorization: Bearer <token>（ローカルの CLI やスクリプト用） */
export class BearerTokenAuthenticator implements Authenticator {
  readonly name = "bearer";
  private readonly expected: Buffer;

  constructor(token: string) {
    this.expected = Buffer.from(token);
  }

  async authenticate(headers: Headers): Promise<Principal | null> {
    const h = headers.get("authorization");
    if (!h?.toLowerCase().startsWith("bearer ")) return null;
    const got = Buffer.from(h.slice(7).trim());
    if (got.length !== this.expected.length || !timingSafeEqual(got, this.expected)) throw new AuthError("トークンが不正です");
    return { kind: "token", subject: "api-token" };
  }
}

export type AuthVariables = { principal: Principal };

/**
 * 注意: cloudflared は 127.0.0.1 から接続してくるので、「ループバックなら信用する」は絶対にやらない。
 */
export function authMiddleware(authenticators: Authenticator[], opts: { disabled: boolean; logger: Logger }): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    if (opts.disabled) {
      c.set("principal", { kind: "anonymous", subject: "anonymous" });
      return next();
    }
    for (const a of authenticators) {
      try {
        const p = await a.authenticate(c.req.raw.headers, (n) => getCookie(c, n));
        if (p) {
          c.set("principal", p);
          return next();
        }
      } catch (e) {
        if (e instanceof AuthError) {
          opts.logger.warn("auth rejected", { authenticator: a.name, reason: e.message, path: c.req.path });
          return c.json({ error: { code: "unauthorized", message: e.message } }, 401);
        }
        throw e;
      }
    }
    return c.json({ error: { code: "unauthorized", message: "認証が必要です" } }, 401);
  };
}
