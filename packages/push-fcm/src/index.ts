// karakuri のアプリ（Android）へ、Firebase Cloud Messaging で届ける（docs/mobile-app.md 7 章）
// 中身は端末の鍵で AES-256-GCM で暗号化し、データだけのメッセージで送る。Google に伝わるのは時刻と宛先だけ
import { createCipheriv, createSign, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { KarakuriError, type PushDevice, type PushMessage, type PushResult, type PushSender, type PushTarget } from "@karakuri/core";

export interface FcmTarget {
  kind: "fcm";
  /** アプリを入れるたびに作る ID。登録し直しても、同じ端末として置き換える */
  installId: string;
  /** FCM の登録トークン */
  token: string;
  /** 端末が作った AES-256-GCM の鍵（base64、32 バイト） */
  key: string;
}

/** サービスアカウントの JSON のうち、使うところ */
export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface FcmOptions {
  /** サービスアカウントの JSON。ファイルの場所か中身 */
  serviceAccount: string | ServiceAccount;
  /** テスト用 */
  fetch?: typeof fetch;
  now?: () => number;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 15_000;

export function fcmPush(o: FcmOptions): PushSender {
  const http = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  let account: Promise<ServiceAccount> | undefined;
  let token: { value: string; until: number } | undefined;

  const load = () =>
    (account ??= (typeof o.serviceAccount === "string" ? readFile(o.serviceAccount, "utf8").then((s) => JSON.parse(s) as ServiceAccount) : Promise.resolve(o.serviceAccount)).catch((e) => {
      account = undefined;
      throw e;
    }));

  async function accessToken(sa: ServiceAccount): Promise<string> {
    if (token && token.until > now() + 60_000) return token.value;
    const iat = Math.floor(now() / 1000);
    const uri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
    const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: sa.client_email, scope: SCOPE, aud: uri, iat, exp: iat + 3600 })}`;
    const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
    const r = await http(uri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`アクセストークンを取れません：HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { access_token: string; expires_in?: number };
    token = { value: j.access_token, until: now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  return {
    kind: "fcm",
    parseTarget(raw) {
      const t = parseTarget(raw);
      return { key: t.installId, target: t as unknown as PushTarget };
    },
    async send(device: PushDevice, m: PushMessage): Promise<PushResult> {
      if (device.target.kind !== "fcm") return { status: "failed", error: `未対応の通知先: ${device.target.kind}` };
      const t = device.target as unknown as FcmTarget;
      let sa: ServiceAccount;
      let bearer: string;
      try {
        sa = await load();
        bearer = await accessToken(sa);
      } catch (e) {
        return { status: "retry", error: e instanceof Error ? e.message : String(e) };
      }
      try {
        const r = await http(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify({ message: { token: t.token, data: encrypt(t.key, m), android: { priority: "high", ttl: `${m.ttlSeconds}s` } } }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (r.ok) return { status: "ok" };
        if (r.status === 401) token = undefined;
        return failure(r.status, await r.text().catch(() => ""), r.headers.get("retry-after"));
      } catch (e) {
        return { status: "retry", error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

export function parseTarget(raw: Record<string, unknown>): FcmTarget {
  const bad = (why: string) => new KarakuriError("invalid", `FCM の通知先が不正です：${why}`);
  const { installId, token, key } = raw;
  if (typeof installId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(installId)) throw bad("installId");
  if (typeof token !== "string" || token.length < 10 || token.length > 4096) throw bad("token");
  if (typeof key !== "string" || Buffer.from(key, "base64").length !== 32) throw bad("key");
  return { kind: "fcm", installId, token, key };
}

/** アプリが復号する形。{ v: "1", iv, ct }（ct は暗号文の後ろに 16 バイトの認証タグ） */
export function encrypt(key: string, m: PushMessage): Record<string, string> {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const plain = JSON.stringify({ title: m.title, body: m.body, path: m.path, tag: m.tag });
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final(), c.getAuthTag()]);
  return { v: "1", iv: iv.toString("base64"), ct: ct.toString("base64") };
}

function failure(status: number, body: string, retryAfter: string | null): PushResult {
  // 登録が消えた端末は UNREGISTERED（404）か、トークンの形が違う INVALID_ARGUMENT（400）
  if (status === 404 || (status === 400 && /registration token|UNREGISTERED|INVALID_ARGUMENT/.test(body) && /token/i.test(body))) return { status: "gone" };
  const error = `HTTP ${status}${body ? `：${body.slice(0, 200)}` : ""}`;
  if (status !== 429 && status < 500) return { status: "failed", error };
  const after = Number(retryAfter);
  return { status: "retry", error, ...(after > 0 ? { afterMs: after * 1000 } : {}) };
}
