// ログインの状態。サーバーの URL と、端末用のトークン（docs/mobile-app.md の 6 章）
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as WebBrowser from "expo-web-browser";
import { clearCache } from "./platform/cache";
import { storage } from "./platform/storage";
import { normalizeServer, queryOf } from "./url";

export { normalizeServer, queryOf };

/** サーバーが認めている、アプリ専用の戻り先 */
export const REDIRECT_URI = "app.karakuri.mobile:/oauth";

const KEY_SERVER = "karakuri:server";
const KEY_TOKEN = "karakuri:token";
const KEY_TOKEN_ID = "karakuri:token-id";

export interface Session {
  /** 末尾の / はない */
  server: string;
  token: string;
  /** ログアウトで消すトークンの ID。貼り付けたトークンでは分からない */
  tokenId?: string;
}

interface SessionState {
  loaded: boolean;
  session?: Session;
  /** 前回のサーバーの URL（ログイン画面に出す） */
  lastServer?: string;
  /** ブラウザでログインする。やめたときは false */
  loginWithBrowser(server: string): Promise<boolean>;
  /** 設定画面で発行したトークンでログインする（開発中の確かめ用） */
  loginWithToken(server: string, token: string): Promise<void>;
  /** トークンをサーバーから消し、この端末からも消す */
  logout(): Promise<void>;
  /** サーバーに断られたとき。トークンだけ消す */
  forget(): Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

const base64url = (b64: string) => b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function randomVerifier(): string {
  const bytes = Crypto.getRandomBytes(32);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return base64url(btoa(bin));
}

const deviceLabel = () => Device.deviceName ?? Device.modelName ?? "karakuri アプリ";

/** 保存してあるログイン。画面のない処理（ウィジェットなど）からも読む */
export async function loadSession(): Promise<Session | undefined> {
  const [server, token, tokenId] = await Promise.all([storage.get(KEY_SERVER), storage.get(KEY_TOKEN, { secure: true }), storage.get(KEY_TOKEN_ID)]);
  return server && token ? { server, token, ...(tokenId ? { tokenId } : {}) } : undefined;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState(false);
  const [session, setSession] = useState<Session>();
  const [lastServer, setLastServer] = useState<string>();

  useEffect(() => {
    void (async () => {
      setLastServer(await storage.get(KEY_SERVER));
      setSession(await loadSession());
      setLoaded(true);
    })();
  }, []);

  const save = useCallback(async (s: Session) => {
    await storage.set(KEY_SERVER, s.server);
    await storage.set(KEY_TOKEN, s.token, { secure: true });
    if (s.tokenId) await storage.set(KEY_TOKEN_ID, s.tokenId);
    else await storage.delete(KEY_TOKEN_ID);
    setLastServer(s.server);
    setSession(s);
  }, []);

  const forget = useCallback(async () => {
    await storage.delete(KEY_TOKEN, { secure: true });
    await storage.delete(KEY_TOKEN_ID);
    await clearCache().catch(() => {}); // 前の会話を端末に残さない
    setSession(undefined);
  }, []);

  const loginWithBrowser = useCallback(
    async (raw: string) => {
      const server = normalizeServer(raw);
      const verifier = randomVerifier();
      const challenge = base64url(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 }));
      const state = randomVerifier();
      const params = { code_challenge: challenge, code_challenge_method: "S256", redirect_uri: REDIRECT_URI, state, label: deviceLabel() };
      const url = `${server}/auth/native/authorize?${Object.entries(params)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("&")}`;
      const r = await WebBrowser.openAuthSessionAsync(url, REDIRECT_URI);
      if (r.type !== "success") return false;
      const back = queryOf(r.url);
      if (back.state !== state) throw new Error("ログインの応答が一致しません。もう一度お試しください");
      if (back.error === "access_denied") return false;
      if (back.error || !back.code) throw new Error(`ログインできませんでした（${back.error ?? "code がありません"}）`);
      const res = await fetch(`${server}/auth/native/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: back.code, code_verifier: verifier }),
      });
      const body = (await res.json().catch(() => ({}))) as { access_token?: string; token_id?: string; error?: { message?: string } };
      if (!res.ok || !body.access_token) throw new Error(body.error?.message ?? `ログインできませんでした（HTTP ${res.status}）`);
      await save({ server, token: body.access_token, ...(body.token_id ? { tokenId: body.token_id } : {}) });
      return true;
    },
    [save],
  );

  const loginWithToken = useCallback(
    async (raw: string, token: string) => {
      const server = normalizeServer(raw);
      const t = token.trim();
      if (!t.startsWith("krk_")) throw new Error("トークンは krk_ から始まります");
      const res = await fetch(`${server}/v1/me`, { headers: { authorization: `Bearer ${t}` } });
      if (res.status === 401) throw new Error("トークンが使えません。設定画面で発行し直してください");
      if (!res.ok) throw new Error(`サーバーにつながりません（HTTP ${res.status}）`);
      await save({ server, token: t });
    },
    [save],
  );

  const logout = useCallback(async () => {
    if (session?.tokenId) {
      // 届かなくても、この端末からは消す。残ったトークンは設定画面の一覧から消せる
      await fetch(`${session.server}/v1/tokens/${encodeURIComponent(session.tokenId)}`, { method: "DELETE", headers: { authorization: `Bearer ${session.token}` } }).catch(() => {});
    }
    await forget();
  }, [session, forget]);

  const value = useMemo(() => ({ loaded, session, lastServer, loginWithBrowser, loginWithToken, logout, forget }), [loaded, session, lastServer, loginWithBrowser, loginWithToken, logout, forget]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error("SessionProvider がありません");
  return v;
}
