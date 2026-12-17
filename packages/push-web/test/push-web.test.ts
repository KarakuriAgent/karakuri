import { describe, expect, it, vi } from "vitest";
import type { PushDevice, PushMessage, SecretStore } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { webPush } from "../src/index.js";

const device: PushDevice = {
  id: "psh_1", label: "x", createdAt: "",
  target: { kind: "web", endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" }, origin: "https://k.example" },
};
const message: PushMessage = { title: "秘書", body: "本文", path: "/b/a", tag: "reply:ses_1", ttlSeconds: 60 };
const fail = (statusCode?: number, headers = {}) => Object.assign(new Error("x"), { statusCode, headers, body: "why" });

describe("web push", () => {
  it("sends a declarative message without personal contact details", async () => {
    const request = vi.fn(async (..._a: any[]) => ({}) as any);
    const s = webPush({ secrets: createMemoryStores().secrets, request });
    expect(await s.send(device, message)).toEqual({ status: "ok" });
    const [sub, body, o] = request.mock.calls[0]!;
    expect(sub).toEqual({ endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } });
    expect(JSON.parse(body)).toEqual({ web_push: 8030, notification: { title: "秘書", body: "本文", tag: "reply:ses_1", lang: "ja", navigate: "https://k.example/b/a" } });
    expect(o).toMatchObject({ TTL: 60, urgency: "high", vapidDetails: { subject: "https://github.com/KarakuriAgent/karakuri", publicKey: await s.publicKey!() } });
    expect(o.topic).toMatch(/^[\w-]{32}$/);
  });

  it("makes the key once, and again only when it cannot be read", async () => {
    const { secrets } = createMemoryStores();
    const keys = await Promise.all([webPush({ secrets })].flatMap((s) => [s.publicKey!(), s.publicKey!()]));
    expect(keys[0]).toBe(keys[1]);
    expect(await webPush({ secrets }).publicKey!()).toBe(keys[0]);
    const broken: SecretStore = { ...secrets, get: async () => Promise.reject(new Error("bad key")), set: vi.fn(async () => {}) };
    expect(await webPush({ secrets: broken }).publicKey!()).not.toBe(keys[0]);
    expect(broken.set).toHaveBeenCalledOnce();
  });

  it("tells a dead device from a temporary failure", async () => {
    const send = async (e: Error) => webPush({ secrets: createMemoryStores().secrets, request: async () => Promise.reject(e) }).send(device, message);
    for (const s of [404, 410]) expect(await send(fail(s))).toEqual({ status: "gone" });
    expect(await send(fail(429, { "retry-after": "7" }))).toMatchObject({ status: "retry", afterMs: 7000 });
    expect(await send(fail(503))).toMatchObject({ status: "retry" });
    expect(await send(fail())).toMatchObject({ status: "retry" });
    expect(await send(fail(403))).toEqual({ status: "failed", error: "HTTP 403：why" });
  });
});
