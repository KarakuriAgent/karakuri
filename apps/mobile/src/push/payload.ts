// サーバー（packages/push-fcm）が暗号化した通知の中身を開く。端末の機能には触らない（テストできるように）
import { gcm } from "@noble/ciphers/aes.js";

export interface PushPayload {
  title: string;
  body: string;
  /** 開く会話（/b/<id> か /c/<id>） */
  path: string;
  /** 同じものは置き換える */
  tag: string;
}

type Sealed = { v: string; iv: string; ct: string };

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toBase64(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

/**
 * 受け取ったデータから、暗号化した中身（{ v, iv, ct }）を探す。
 * 受け取り方（表にいるとき・裏の処理）で入れ物の形が違い、JSON の文字列のこともあるので、入れ子をたどる
 */
export function findSealed(x: unknown, depth = 0): Sealed | undefined {
  if (depth > 5 || x == null) return undefined;
  if (typeof x === "string") {
    if (!x.startsWith("{")) return undefined;
    try {
      return findSealed(JSON.parse(x), depth + 1);
    } catch {
      return undefined;
    }
  }
  if (typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  if (o.v === "1" && typeof o.iv === "string" && typeof o.ct === "string") return { v: o.v, iv: o.iv, ct: o.ct };
  for (const v of Object.values(o)) {
    const found = findSealed(v, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** 開けなければ undefined（鍵が変わった古い通知など） */
export function open(key: string, sealed: Sealed): PushPayload | undefined {
  try {
    const plain = gcm(fromBase64(key), fromBase64(sealed.iv)).decrypt(fromBase64(sealed.ct));
    const p = JSON.parse(new TextDecoder().decode(plain)) as Partial<PushPayload>;
    if (typeof p.title !== "string" || typeof p.body !== "string" || typeof p.path !== "string" || typeof p.tag !== "string") return undefined;
    // 開く先は、アプリの中の会話だけ
    if (!p.path.startsWith("/") || p.path.startsWith("//")) p.path = "/";
    return p as PushPayload;
  } catch {
    return undefined;
  }
}
