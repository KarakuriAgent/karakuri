import { createHash } from "node:crypto";
import type { PushMessage, PushResult, PushSender, SecretStore, WebPushTarget } from "@karakuri/core";
import { generateVAPIDKeys, sendNotification } from "web-push";

const SECRET_REF = "push:vapid";
/** 送る側の連絡先。個人の情報は入れない */
const SUBJECT = "https://github.com/KarakuriAgent/karakuri";
const TIMEOUT_MS = 15_000;

type VapidKeys = { publicKey: string; privateKey: string };

export interface WebPushOptions {
  secrets: SecretStore;
  /** テスト用 */
  request?: typeof sendNotification;
}

/** ブラウザの標準の仕組み（Web Push）で届ける。中身は端末の鍵で暗号化される */
export function webPush(o: WebPushOptions): PushSender {
  let keys: Promise<VapidKeys> | undefined;
  const vapid = () =>
    (keys ??= loadKeys(o.secrets).catch((e) => {
      keys = undefined;
      throw e;
    }));
  const request = o.request ?? sendNotification;
  return {
    kind: "web",
    publicKey: async () => (await vapid()).publicKey,
    async send({ target }, m): Promise<PushResult> {
      if (target.kind !== "web") return { status: "failed", error: `未対応の通知先: ${target.kind}` };
      const web = target as WebPushTarget;
      try {
        await request({ endpoint: web.endpoint, keys: web.keys }, payload(web, m), {
          vapidDetails: { subject: SUBJECT, ...(await vapid()) },
          TTL: m.ttlSeconds,
          urgency: "high",
          // 端末に届く前なら、新しいもので置き換わる。32 文字まで
          topic: createHash("sha256").update(m.tag).digest("base64url").slice(0, 32),
          timeout: TIMEOUT_MS,
        });
        return { status: "ok" };
      } catch (e) {
        return failure(e);
      }
    },
  };
}

/** Declarative Web Push の形。対応する Safari は OS が表示し、ほかは sw.js が同じものを読む */
export function payload(target: WebPushTarget, m: PushMessage): string {
  return JSON.stringify({
    web_push: 8030,
    notification: { title: m.title, body: m.body, tag: m.tag, lang: "ja", navigate: new URL(m.path, target.origin).href },
  });
}

async function loadKeys(secrets: SecretStore): Promise<VapidKeys> {
  // 暗号化の鍵が変わって読めなければ作り直す。端末は、次に開いたときに登録し直す
  const saved = await secrets.get(SECRET_REF).catch(() => undefined);
  if (saved) return JSON.parse(saved) as VapidKeys;
  const made = generateVAPIDKeys();
  await secrets.set(SECRET_REF, JSON.stringify(made));
  return made;
}

function failure(e: unknown): PushResult {
  const { statusCode: status, headers, body, message } = e as { statusCode?: number; headers?: Record<string, string>; body?: string; message?: string };
  if (status === 404 || status === 410) return { status: "gone" };
  if (status === undefined) return { status: "retry", error: message || String(e) };
  const error = `HTTP ${status}${body ? `：${body.slice(0, 200)}` : ""}`;
  if (status !== 429 && status < 500) return { status: "failed", error };
  const after = Number(headers?.["retry-after"]);
  return { status: "retry", error, ...(after > 0 ? { afterMs: after * 1000 } : {}) };
}
