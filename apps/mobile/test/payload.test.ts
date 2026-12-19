import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encrypt } from "../../../packages/push-fcm/src/index";
import { findSealed, open } from "../src/push/payload";

const key = randomBytes(32).toString("base64");
const m = { title: "秘書", body: "返事が届きました", path: "/b/bot_1", tag: "reply:ses_1", ttlSeconds: 60 };

describe("push payload", () => {
  it("opens what the server sealed", () => {
    expect(open(key, findSealed(encrypt(key, m))!)).toEqual({ title: "秘書", body: "返事が届きました", path: "/b/bot_1", tag: "reply:ses_1" });
  });

  it("finds the sealed part however it is wrapped", () => {
    const d = encrypt(key, m);
    expect(findSealed({ data: { data: JSON.stringify(d) } })).toEqual(d);
    expect(findSealed({ notification: { request: { content: { data: d } } } })).toEqual(d);
    expect(findSealed({ data: "not json" })).toBeUndefined();
  });

  it("refuses a wrong key and outside links", () => {
    expect(open(randomBytes(32).toString("base64"), encrypt(key, m))).toBeUndefined();
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
    const plain = JSON.stringify({ ...m, path: "https://evil.example/" });
    const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]).toString("base64");
    expect(open(key, { v: "1", iv: iv.toString("base64"), ct })?.path).toBe("/");
  });
});
