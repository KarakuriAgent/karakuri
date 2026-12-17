// OAuth のログイン、トークンの保管と更新。
// SDK の auth() は、更新に失敗すると新しい登録や認可に進む。実行中にそうさせないよう、更新だけは自分で行う。
import { randomBytes } from "node:crypto";
import {
  auth,
  type AuthProvider,
  ClientCredentialsProvider,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  type FetchLike,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  OAuthError,
  OAuthErrorCode,
  refreshAuthorization,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { invalid, isLoopback, KarakuriError, KeyedLock, type LoginFailure, type ToolDriver, type ToolLogin, type ToolProviderRuntime } from "@karakuri/core";
import { LoginRequired, RefreshFailed } from "./failures.js";

export const OAUTH_SECRET = "oauth";
export const CLIENT_METADATA_PATH = "/oauth/client-metadata.json";
const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;
const FETCH_TIMEOUT_MS = 20_000;
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

export interface OAuthConfig {
  url: string;
  auth: "oauth" | "client";
  clientId?: string;
  scope?: string;
}

/** tool:<ID>:oauth に、暗号化して置く */
interface Saved {
  /** これが今の設定と違えば使わない。前のサーバーのトークンを、別の所へ送らないため */
  url: string;
  clientId?: string;
  discovery?: OAuthDiscoveryState;
  client?: StoredOAuthClientInformation;
  tokens?: StoredOAuthTokens;
  /** 更新を断られた。ユーザーがログインし直すまで使えない */
  required?: boolean;
  /** client のとき。最初に鍵を渡した認可サーバー */
  issuer?: string;
}

interface Pending {
  providerId: string;
  userId: string;
  at: number;
  config: OAuthConfig;
  provider: LoginFlow;
}

export type { LoginFailure };
const loginError = (login: LoginFailure, message: string) => new KarakuriError("invalid", message, { login });

const configOf = (p: ToolProviderRuntime) => p.config as unknown as OAuthConfig;
const same = (a: { url: string; clientId?: string }, b: { url: string; clientId?: string }) => a.url === b.url && a.clientId === b.clientId;

async function load(p: ToolProviderRuntime): Promise<{ raw?: string; saved?: Saved }> {
  const raw = await p.secret(OAUTH_SECRET);
  if (!raw) return {};
  try {
    const saved = JSON.parse(raw) as Saved;
    return same(saved, configOf(p)) ? { raw, saved } : { raw };
  } catch {
    return { raw };
  }
}

/** 認可サーバーとのやりとり。行き先は MCP サーバーが決めるので、https だけにし、秘密を送る要求は転送させない */
function authFetch(serverUrl: string): FetchLike {
  const local = isLoopback(serverUrl);
  return async (input, init) => {
    const url = new URL(String(input));
    if (url.protocol !== "https:" && !(local && isLoopback(url.href))) throw new Error("認可サーバーの URL が https ではありません");
    const post = (init?.method ?? "GET").toUpperCase() !== "GET";
    const signal = AbortSignal.any([AbortSignal.timeout(FETCH_TIMEOUT_MS), ...(init?.signal ? [init.signal] : [])]);
    return fetch(url, { ...init, signal, ...(post ? { redirect: "error" as const } : {}) });
  };
}

/**
 * Google は offline_access のスコープを使わず、access_type=offline がないと更新用のトークンを渡さない。
 * なければ 1 時間でログインし直しになる。prompt=consent は、前に許可したことがあっても渡させるため
 */
export function withOfflineAccess(url: URL, issuer: string | undefined): URL {
  if (!issuer || new URL(issuer).hostname !== "accounts.google.com") return url;
  const next = new URL(url);
  next.searchParams.set("access_type", "offline");
  next.searchParams.set("prompt", "consent");
  return next;
}

/** 認可サーバーに見せる karakuri の情報。動的登録と、公開する URL（CIMD）の両方で使う */
export function clientMetadata(redirectUrl: string, method = "none"): OAuthClientMetadata {
  return {
    client_name: "karakuri",
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
  };
}

/** 1 回のログイン。終わるまでメモリにだけ置き、今のログインには触らない */
class LoginFlow implements OAuthClientProvider {
  readonly sdkLogger = quiet;
  readonly clientMetadata: OAuthClientMetadata;
  clientMetadataUrl?: string;
  opened?: URL;
  saved?: StoredOAuthTokens;
  private verifier = "";

  constructor(
    readonly redirectUrl: string,
    private readonly stateValue: string,
    private discovery: OAuthDiscoveryState,
    private client: StoredOAuthClientInformation | undefined,
    method: string,
  ) {
    this.clientMetadata = clientMetadata(redirectUrl, method);
  }

  state = () => this.stateValue;
  clientInformation = () => this.client;
  saveClientInformation = (c: StoredOAuthClientInformation) => void (this.client = c);
  tokens = () => this.saved;
  saveTokens = (t: StoredOAuthTokens) => void (this.saved = t);
  redirectToAuthorization = (url: URL) => void (this.opened = url);
  saveCodeVerifier = (v: string) => void (this.verifier = v);
  codeVerifier = () => this.verifier;
  discoveryState = () => this.discovery;
  saveDiscoveryState = (d: OAuthDiscoveryState) => void (this.discovery = d);
}

export class OAuth {
  private readonly pending = new Map<string, Pending>();
  /** 更新用のトークンは 1 回しか使えないことが多い。提供元ごとに 1 つずつ行う */
  private readonly lock = new KeyedLock();

  readonly login: NonNullable<ToolDriver["login"]> = {
    status: async (p): Promise<ToolLogin | undefined> => {
      if (configOf(p).auth !== "oauth") return undefined;
      const { saved } = await load(p);
      return { state: !saved ? "none" : saved.required || !saved.tokens ? "required" : "ok" };
    },
    start: (p, o) => this.start(p, o),
    finish: (params, userId, runtime) => this.finish(params, userId, runtime),
    logout: async (p) => void (await p.setInternalSecret(OAUTH_SECRET, undefined)),
  };

  private async start(p: ToolProviderRuntime, o: { redirectUrl: string; userId: string }): Promise<{ url: string }> {
    const config = configOf(p);
    if (config.auth !== "oauth") throw invalid(`「${p.name}」はログインを使わない設定です`);
    const fetchFn = authFetch(config.url);
    const needClient = invalid(`「${p.name}」には karakuri を自動で登録できません。クライアント ID を入力してください。戻り先の URL には ${o.redirectUrl} を登録してください`);
    try {
      const hint = await challenge(config.url);
      const found = await discoverOAuthServerInfo(config.url, { fetchFn, ...(hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl } : {}) });
      const meta = found.authorizationServerMetadata;
      const discovery: OAuthDiscoveryState = { ...found, ...(hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl.href } : {}) };

      const secret = config.clientId ? await p.secret("clientSecret") : undefined;
      const client = config.clientId ? { client_id: config.clientId, ...(secret ? { client_secret: secret } : {}) } : undefined;
      const methods = meta?.token_endpoint_auth_methods_supported;
      const method = !methods || methods.includes("none") ? "none" : methods.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic";

      const state = randomBytes(32).toString("base64url");
      const flow = new LoginFlow(o.redirectUrl, state, discovery, client, method);
      if (!client && meta && !meta.registration_endpoint) {
        const url = new URL(CLIENT_METADATA_PATH, o.redirectUrl);
        if (!meta.client_id_metadata_document_supported || url.protocol !== "https:") throw needClient;
        flow.clientMetadataUrl = url.href;
      }
      const scope = config.scope ?? hint.scope;
      await auth(flow, { serverUrl: config.url, fetchFn, forceReauthorization: true, ...(scope ? { scope } : {}) });
      const url = flow.opened && withOfflineAccess(flow.opened, meta?.issuer ?? discovery.authorizationServerUrl);
      if (!url || (url.protocol !== "https:" && !(isLoopback(config.url) && isLoopback(url.href)))) throw new Error("認可の URL が正しくありません");

      this.sweep();
      this.pending.set(state, { providerId: p.id, userId: o.userId, at: Date.now(), config, provider: flow });
      return { url: url.href };
    } catch (e) {
      if (e instanceof KarakuriError) throw e;
      // 相手が返した文章は出さない
      throw invalid(`「${p.name}」のログインを始められませんでした。URL と、ログインに対応したサーバーかを確かめてください`);
    }
  }

  private async finish(params: URLSearchParams, userId: string, runtime: (id: string) => Promise<ToolProviderRuntime>): Promise<{ providerId: string } | undefined> {
    const state = params.get("state") ?? "";
    const cur = this.pending.get(state);
    if (!cur) return undefined;
    this.pending.delete(state); // 1 回だけ
    const { providerId, provider, config } = cur;
    if (cur.userId !== userId) throw loginError("failed", "ログインを始めたユーザーと違います");
    if (Date.now() - cur.at > PENDING_TTL_MS) throw loginError("expired", "時間が空きすぎました。もう一度ログインしてください");
    if (params.has("error")) throw params.get("error") === "access_denied" ? loginError("denied", "許可されませんでした") : loginError("failed", "ログインできませんでした");
    const code = params.get("code");
    if (!code) throw loginError("failed", "ログインできませんでした");

    const p = await runtime(providerId);
    if (configOf(p).auth !== "oauth" || !same(config, configOf(p))) throw loginError("failed", "途中で設定が変わりました。もう一度ログインしてください");
    try {
      await auth(provider, { serverUrl: config.url, authorizationCode: code, iss: params.get("iss") ?? undefined, fetchFn: authFetch(config.url), ...(config.scope ? { scope: config.scope } : {}) });
    } catch {
      throw loginError("failed", "ログインを完了できませんでした。もう一度ログインしてください");
    }
    const saved: Saved = {
      url: config.url,
      ...(config.clientId ? { clientId: config.clientId } : {}),
      discovery: provider.discoveryState(),
      // 入力された秘密は、別に保存してある
      client: withoutSecret(provider.clientInformation()!, !!config.clientId),
      tokens: provider.saved!,
    };
    const ok = await this.lock.run(providerId, () => p.setInternalSecret(OAUTH_SECRET, JSON.stringify(saved)));
    if (!ok) throw loginError("failed", "途中で設定が変わりました。もう一度ログインしてください");
    return { providerId };
  }

  private sweep(): void {
    for (const [k, v] of this.pending) if (Date.now() - v.at > PENDING_TTL_MS) this.pending.delete(k);
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
  }

  /** 接続 1 本分。使うトークンは、要求のたびに読む */
  transport(p: ToolProviderRuntime): { authProvider: AuthProvider; fetch: FetchLike } {
    const used = new WeakMap<Response, string | null>();
    return configOf(p).auth === "client" ? this.machine(p, used) : this.user(p, used);
  }

  private user(p: ToolProviderRuntime, used: WeakMap<Response, string | null>) {
    return {
      fetch: remember(used),
      authProvider: {
        token: async () => {
          const { saved } = await load(p);
          if (!saved?.tokens || saved.required) throw new LoginRequired();
          return saved.tokens.access_token;
        },
        onUnauthorized: async ({ response }: { response: Response }) => {
          const sent = used.get(response)?.replace(/^Bearer /, "");
          await response.body?.cancel().catch(() => {});
          await this.lock.run(p.id, () => this.refresh(p, sent));
        },
      },
    };
  }

  private async refresh(p: ToolProviderRuntime, sent: string | undefined): Promise<void> {
    const { raw, saved } = await load(p);
    if (!saved?.tokens || saved.required) throw new LoginRequired();
    // 待っている間に、ほかの呼び出しが更新した
    if (sent && sent !== saved.tokens.access_token) return;

    /** 読んだ後にログインし直していたら、上書きしない */
    const save = async (next: Saved) => {
      if ((await p.secret(OAUTH_SECRET)) !== raw) return;
      if (!(await p.setInternalSecret(OAUTH_SECRET, JSON.stringify(next)))) throw new LoginRequired();
    };
    const giveUp = async () => {
      await save({ ...saved, tokens: undefined, required: true });
      throw new LoginRequired();
    };
    const { refresh_token: refreshToken } = saved.tokens;
    if (!refreshToken || !saved.client || !saved.discovery) return giveUp();

    const secret = saved.clientId ? await p.secret("clientSecret") : undefined;
    let tokens;
    try {
      tokens = await refreshAuthorization(saved.discovery.authorizationServerUrl, {
        metadata: saved.discovery.authorizationServerMetadata,
        clientInformation: { ...saved.client, ...(secret ? { client_secret: secret } : {}) },
        refreshToken,
        resource: saved.discovery.resourceMetadata?.resource,
        fetchFn: authFetch(saved.url),
      });
    } catch (e) {
      // 断られたときだけ、ログインし直してもらう。通信の失敗や 5xx では、今のトークンを残す
      const refused: string[] = [OAuthErrorCode.InvalidGrant, OAuthErrorCode.InvalidClient, OAuthErrorCode.UnauthorizedClient];
      if (e instanceof OAuthError && refused.includes(e.code)) return giveUp();
      throw new RefreshFailed();
    }
    await save({ ...saved, tokens: { ...saved.tokens, ...tokens } });
  }

  /** 鍵だけのログイン。トークンはメモリにだけ置く */
  private machine(p: ToolProviderRuntime, used: WeakMap<Response, string | null>) {
    const config = configOf(p);
    let token: string | undefined;
    const fetchToken = async () => {
      const clientSecret = await p.secret("clientSecret");
      if (!config.clientId || !clientSecret) throw invalid("クライアント ID とシークレットが設定されていません");
      const { saved } = await load(p);
      const hint = await challenge(config.url);
      const provider = new ClientCredentialsProvider({ clientId: config.clientId, clientSecret, scope: config.scope, logger: quiet, ...(saved?.issuer ? { expectedIssuer: saved.issuer } : {}) } as ConstructorParameters<typeof ClientCredentialsProvider>[0]);
      const scope = config.scope ?? hint.scope;
      await auth(provider, { serverUrl: config.url, fetchFn: authFetch(config.url), ...(hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) });
      const got = provider.tokens();
      if (!got) throw new Error("トークンを受け取れませんでした");
      // 次からは、同じ認可サーバーにだけ鍵を渡す
      if (!saved?.issuer && got.issuer) await p.setInternalSecret(OAUTH_SECRET, JSON.stringify({ url: config.url, clientId: config.clientId, issuer: got.issuer } satisfies Saved));
      token = got.access_token;
    };
    const renew = (sent?: string) =>
      this.lock.run(p.id, async () => {
        if (token && sent !== token) return;
        try {
          await fetchToken();
        } catch (e) {
          throw e instanceof KarakuriError ? e : new RefreshFailed();
        }
      });
    return {
      fetch: remember(used),
      authProvider: {
        token: async () => {
          if (!token) await renew();
          return token;
        },
        onUnauthorized: async ({ response }: { response: Response }) => {
          await response.body?.cancel().catch(() => {});
          await renew(used.get(response)?.replace(/^Bearer /, ""));
        },
      },
    };
  }
}

const withoutSecret = (c: StoredOAuthClientInformation, drop: boolean): StoredOAuthClientInformation => {
  if (!drop) return c;
  const { client_secret: _, ...rest } = c as StoredOAuthClientInformation & { client_secret?: string };
  return rest as StoredOAuthClientInformation;
};

/** どのトークンで送った要求かを覚える。並んだ呼び出しが同時に断られても、更新を 1 回にするため */
const remember =
  (used: WeakMap<Response, string | null>): FetchLike =>
  async (input, init) => {
    const r = await fetch(input, init);
    used.set(r, new Headers(init?.headers).get("authorization"));
    return r;
  };

/** ログインなしで一度呼び、認可サーバーの場所と必要な権限を教えてもらう。教えないサーバーもある */
async function challenge(url: string): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  const r = await fetch(url, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "karakuri", version: "0.1.0" } } }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  await r.body?.cancel().catch(() => {});
  if (r.status !== 401) return {};
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(r);
  return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
}
