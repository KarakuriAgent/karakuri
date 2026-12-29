import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { createMemoryStores } from "@karakuri/store-memory";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";
import { cleanName, UPLOAD_CHUNK_BYTES, UploadStore } from "../src/uploads.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "krk-uploads-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("UploadStore", () => {
  it("小さいものは 1 回でそろい、持ち主だけが読める", () => {
    const s = new UploadStore(dir);
    const info = s.begin({ name: "../a/メモ.txt", mimeType: "text/plain", size: 3, owner: "plugin:code" }, bytes(3));
    expect(info).toMatchObject({ name: "メモ.txt", mimeType: "text/plain", size: 3, received: 3, done: true });
    expect(s.get(info.id, "app")).toBeUndefined();
    expect(s.get(info.id, "plugin:other")).toBeUndefined();
    expect(readFileSync(s.get(info.id, "plugin:code")!.path)).toEqual(Buffer.from(bytes(3)));
    expect(s.remove(info.id, "app")).toBe(false);
    expect(s.remove(info.id, "plugin:code")).toBe(true);
    expect(s.get(info.id, "plugin:code")).toBeUndefined();
  });

  it("分けて受け取り、位置がずれていれば正しい位置を返す", () => {
    const s = new UploadStore(dir);
    const info = s.begin({ name: "a.bin", mimeType: "", size: 10, owner: "app" }, bytes(4, 1));
    expect(info).toMatchObject({ received: 4, done: false, mimeType: "application/octet-stream" });
    expect(s.get(info.id, "app")).toBeUndefined();
    expect(() => s.append(info.id, 2, bytes(2), "app")).toThrow(expect.objectContaining({ code: "conflict", details: { received: 4 } }));
    expect(() => s.append(info.id, 4, bytes(2), "plugin:x")).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => s.append(info.id, 4, bytes(7), "app")).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(s.append(info.id, 4, bytes(6, 2), "app")).toMatchObject({ received: 10, done: true });
    expect([...s.take(info.id, "app").data]).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(() => s.take(info.id, "app")).toThrow(expect.objectContaining({ code: "not_found" }));
  });

  it("大きすぎるものは断る", () => {
    const s = new UploadStore(dir);
    expect(() => s.begin({ name: "x", mimeType: "", size: 101 * 1024 * 1024, owner: "app" }, bytes(1))).toThrow("100 MB");
    expect(() => s.begin({ name: "x", mimeType: "", size: 2, owner: "app" }, bytes(3))).toThrow("size");
  });

  it("送りかけは 1 時間、そろったものは 24 時間で消す", () => {
    let now = 0;
    const s = new UploadStore(dir, () => now);
    const partial = s.begin({ name: "p", mimeType: "", size: 2, owner: "app" }, bytes(1));
    const done = s.begin({ name: "d", mimeType: "", size: 1, owner: "app" }, bytes(1));
    now = 61 * 60_000;
    s.sweep();
    expect(() => s.append(partial.id, 1, bytes(1), "app")).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(s.get(done.id, "app")).toBeDefined();
    now = 25 * 60 * 60_000;
    expect(s.get(done.id, "app")).toBeUndefined();
  });

  it("名前の区切りや制御文字を除く", () => {
    expect(cleanName("C:\\Users\\a\\写真.png")).toBe("写真.png");
    expect(cleanName("a\u0000b\n.txt")).toBe("ab.txt");
    expect(cleanName("..")).toBe("file");
    expect(cleanName("")).toBe("file");
  });
});

describe("/v1/uploads と会話への添付", () => {
  let faux: FauxProviderRegistration;
  beforeEach(() => void (faux = registerFauxProvider({ api: "faux-up", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 })));
  afterEach(() => faux.unregister());

  const cfg = (): ServerConfig => ({
    host: "127.0.0.1", port: 0, dataDir: dir, dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
    oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
    webDir: "/nonexistent", localProviders: [],
  });

  async function setup() {
    const authSessions = new MemoryAuthSessionStore();
    const stores = createMemoryStores();
    const c = createContainer(cfg(), { stores, authSessions, logger: silent });
    const uploads = new UploadStore(join(dir, "uploads"));
    const app = createApp({ ...c, logger: silent, version: "test", uploads });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    const request = async (method: string, path: string, body?: Uint8Array<ArrayBuffer> | string, headers: Record<string, string> = {}) => {
      const r = await app.request(path, { method, headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${token}`, ...headers }, ...(body === undefined ? {} : { body }) });
      const text = await r.text();
      return { status: r.status, json: text ? JSON.parse(text) : undefined };
    };
    const call = (method: string, path: string, body?: unknown) => request(method, path, body === undefined ? undefined : JSON.stringify(body), { "content-type": "application/json" });
    await stores.providers.upsert({ id: "p", kind: "faux-up", baseUrl: "http://faux.invalid" } as never);
    await stores.models.upsert({ id: "m", providerId: "p", modelId: "faux-1", name: "m", contextWindow: 8000, maxTokens: 1000, reasoning: false, input: ["text", "image"] } as never);
    await c.config.putAgent({ id: "a", name: "A", modelId: "m", systemPrompt: "", thinkingLevel: "off" } as never);
    return { request, call, uploads };
  }

  it("大きいものは分けて受け取る。1 回の上限を超えると断る", async () => {
    const { request } = await setup();
    const size = UPLOAD_CHUNK_BYTES + 10;
    const first = await request("POST", `/v1/uploads?name=big.bin&size=${size}`, bytes(UPLOAD_CHUNK_BYTES), { "content-type": "application/zip" });
    expect(first).toMatchObject({ status: 201, json: { received: UPLOAD_CHUNK_BYTES, done: false, mimeType: "application/zip" } });
    const rest = await request("PUT", `/v1/uploads/${first.json.id}?offset=${UPLOAD_CHUNK_BYTES}`, bytes(10));
    expect(rest).toMatchObject({ status: 200, json: { received: size, done: true } });
    const over = await request("POST", `/v1/uploads?name=x&size=${size}`, bytes(UPLOAD_CHUNK_BYTES + 2048));
    expect(over.status).toBe(400);
    // 入っていないプラグインのものにはできない
    expect((await request("POST", "/v1/uploads?name=x&size=1&plugin=nope", bytes(1))).status).toBe(400);
  });

  it("送った画像を ID で会話に付け、送れたら消す", async () => {
    const { request, call, uploads } = await setup();
    let seen: unknown[] = [];
    faux.setResponses([
      (ctx) => {
        seen = (ctx.messages.at(-1)!.content as { type: string }[]).filter((p) => p.type === "image");
        return fauxAssistantMessage("見ました");
      },
    ]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const up = await request("POST", "/v1/uploads?name=a.png&size=4", png, { "content-type": "image/png" });
    const s = await call("POST", "/v1/sessions", { agentId: "a" });
    const r = await call("POST", `/v1/sessions/${s.json.id}/messages`, { text: "これ", attachments: [up.json.id] });
    expect(r.status).toBe(200);
    expect(seen).toEqual([expect.objectContaining({ type: "image", mimeType: "image/png", data: "iVBORw==" })]);
    expect(uploads.get(up.json.id, "app")).toBeUndefined();
    // 使い終わった ID はもう付けられない
    expect((await call("POST", `/v1/sessions/${s.json.id}/messages`, { text: "もう一度", attachments: [up.json.id] })).status).toBe(400);
  });

  it("画像でないものは会話に付けられず、ファイルは残る", async () => {
    const { request, call, uploads } = await setup();
    const up = await request("POST", "/v1/uploads?name=a.txt&size=2", bytes(2), { "content-type": "text/plain" });
    const s = await call("POST", "/v1/sessions", { agentId: "a" });
    const r = await call("POST", `/v1/sessions/${s.json.id}/messages`, { text: "これ", attachments: [up.json.id] });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toContain("画像だけ");
    expect(uploads.get(up.json.id, "app")).toBeDefined();
  });
});
