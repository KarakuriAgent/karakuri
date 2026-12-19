import { createDecipheriv, generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { PushDevice, PushMessage } from "@karakuri/core";
import { encrypt, fcmPush, parseTarget } from "../src/index.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const sa = { project_id: "proj", client_email: "x@proj.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const key = randomBytes(32).toString("base64");
const device: PushDevice = { id: "psh_1", label: "Pixel", createdAt: "", target: { kind: "fcm", installId: "inst_12345", token: "tok-abcdefghij", key } };
const message: PushMessage = { title: "秘書", body: "本文", path: "/b/a", tag: "reply:ses_1", ttlSeconds: 60 };

function decrypt(k: string, d: Record<string, string>) {
  const ct = Buffer.from(d.ct!, "base64");
  const dc = createDecipheriv("aes-256-gcm", Buffer.from(k, "base64"), Buffer.from(d.iv!, "base64"));
  dc.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([dc.update(ct.subarray(0, ct.length - 16)), dc.final()]).toString("utf8"));
}

function fakeFetch(send: (body: any) => Response) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("oauth2")) return Response.json({ access_token: "at", expires_in: 3600 });
    return send(JSON.parse(String(init!.body)));
  });
}

describe("fcm push", () => {
  it("encrypts the message so only the device can read it", () => {
    const d = encrypt(key, message);
    expect(d.v).toBe("1");
    expect(JSON.stringify(d)).not.toContain("本文");
    expect(decrypt(key, d)).toEqual({ title: "秘書", body: "本文", path: "/b/a", tag: "reply:ses_1" });
  });

  it("sends a data-only, high priority message and reuses the access token", async () => {
    const f = fakeFetch(() => Response.json({ name: "x" }));
    const s = fcmPush({ serviceAccount: sa, fetch: f as any });
    expect(await s.send(device, message)).toEqual({ status: "ok" });
    expect(await s.send(device, message)).toEqual({ status: "ok" });
    const calls = f.mock.calls.map((c) => String(c[0]));
    expect(calls.filter((u) => u.includes("oauth2"))).toHaveLength(1);
    expect(calls[1]).toBe("https://fcm.googleapis.com/v1/projects/proj/messages:send");
    const body = JSON.parse(String(f.mock.calls[1]![1]!.body));
    expect(body.message.notification).toBeUndefined();
    expect(body.message).toMatchObject({ token: "tok-abcdefghij", android: { priority: "high", ttl: "60s" } });
    expect(decrypt(key, body.message.data).body).toBe("本文");
    expect((f.mock.calls[1]![1]!.headers as Record<string, string>).authorization).toBe("Bearer at");
  });

  it("tells a dead device from a temporary failure", async () => {
    const send = (r: Response) => fcmPush({ serviceAccount: sa, fetch: fakeFetch(() => r) as any }).send(device, message);
    expect(await send(new Response('{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}', { status: 404 }))).toEqual({ status: "gone" });
    expect(await send(new Response('{"error":{"message":"The registration token is not a valid FCM registration token","status":"INVALID_ARGUMENT"}}', { status: 400 }))).toEqual({ status: "gone" });
    expect(await send(new Response("busy", { status: 429, headers: { "retry-after": "5" } }))).toMatchObject({ status: "retry", afterMs: 5000 });
    expect(await send(new Response("x", { status: 503 }))).toMatchObject({ status: "retry" });
    expect(await send(new Response("forbidden", { status: 403 }))).toMatchObject({ status: "failed" });
  });

  it("checks what the app registers", () => {
    expect(parseTarget({ kind: "fcm", installId: "inst_12345", token: "tok-abcdefghij", key })).toEqual(device.target);
    expect(() => parseTarget({ installId: "inst_12345", token: "tok-abcdefghij", key: "short" })).toThrow();
    expect(() => parseTarget({ installId: "x", token: "tok-abcdefghij", key })).toThrow();
    expect(fcmPush({ serviceAccount: sa }).parseTarget!({ kind: "fcm", installId: "inst_12345", token: "tok-abcdefghij", key }).key).toBe("inst_12345");
  });
});
