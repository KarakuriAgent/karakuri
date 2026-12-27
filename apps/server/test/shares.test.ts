import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Stores, ToolDriver } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { shareTools } from "@karakuri/tools-command";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
let root: string;
let stores: Stores;
let c: ReturnType<typeof createContainer>;
let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;

/** 渡された共有をそのまま返す道具 */
const probe: ToolDriver = {
  kind: "probe", label: "確認", description: "", multiple: false, fields: [], needsAgent: true,
  parseConfig: () => ({}),
  discover: async () => [{ name: "seen", description: "", inputSchema: { type: "object" } }],
  execute: async (_p, _t, _a, ctx) => ({ content: [{ type: "text", text: JSON.stringify(ctx.shares ?? null) }] }),
};

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-shares-")));
  stores = createMemoryStores();
  const authSessions = new MemoryAuthSessionStore();
  const share: ToolDriver = { ...shareTools({} as never), execute: (...a) => shareTools(c.shares).execute(...a) };
  c = createContainer(
    {
      host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
      oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
      webDir: "/nonexistent", localProviders: [],
    },
    { stores, authSessions, logger: silent, toolDrivers: [probe, share], workRoot: root },
  );
  await stores.providers.upsert({ id: "p", kind: "openai-completions", baseUrl: "http://127.0.0.1:1" });
  await stores.models.upsert({ id: "m", providerId: "p", modelId: "m", name: "m", contextWindow: 32768, maxTokens: 1000, reasoning: false, input: ["text"] });
  await c.tools.create({ id: "probe", kind: "probe", name: "probe" });
  await c.tools.refresh("probe");
  for (const id of ["mail", "keiri", "boss"])
    await c.config.putAgent({ id, name: id, modelId: "m", thinkingLevel: "off", systemPrompt: "", skills: [], tools: [{ providerId: "probe", include: ["seen"] }] }, { kind: "bot" });
  await c.config.updateSettings({ mainBotId: "boss" });
  const app = createApp({ ...c, version: "test" });
  const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
  call = async (method, path, body) => {
    const r = await app.request(path, { method, headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await r.text();
    return { status: r.status, text, json: /^[[{]/.test(text) ? JSON.parse(text) : undefined };
  };
  mkdirSync(join(root, "mail/mail-attachments"), { recursive: true });
  writeFileSync(join(root, "mail/mail-attachments/請求書.txt"), "1000円");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const seen = async (id: string) => {
  const [spec] = await c.tools.collect((await stores.agents.get(id))!);
  return JSON.parse(((await spec!.execute({}, { runId: "r", sessionId: "s", callId: "c" })).content[0] as { text: string }).text);
};

it("shares a file of a bot without the command tools, and tells tools who may touch it", async () => {
  await c.shares.create("mail", { path: "mail-attachments/請求書.txt", to: ["keiri"], access: "read" });
  const dir = join(root, "_shared/main/請求書.txt");
  expect(await seen("keiri")).toEqual({ read: [dir], write: [] });
  expect(await seen("mail")).toEqual({ read: [], write: [dir] });
  expect(await seen("boss")).toEqual({ read: [], write: [join(root, "_shared/main")] });
});

it("lets the user see, change and end shares, and browse the folder", async () => {
  expect((await call("GET", "/v1/groups/main/shares")).json).toEqual([]);
  expect((await call("GET", "/v1/groups/main/files")).json.entries).toEqual([]);
  const s = await c.shares.create("mail", { path: "mail-attachments/請求書.txt", to: ["keiri"], access: "read" });
  expect((await call("GET", "/v1/groups/main/shares")).json).toMatchObject([{ id: s.id, ownerId: "mail", to: ["keiri"], access: "read", folder: "請求書.txt" }]);
  expect((await call("GET", `/v1/groups/main/files/content?path=${encodeURIComponent("請求書.txt/請求書.txt")}`)).text).toBe("1000円");

  expect((await call("PATCH", `/v1/groups/main/shares/${s.id}`, { to: null, access: "write" })).json).toMatchObject({ to: null, access: "write" });
  expect((await call("PATCH", `/v1/groups/main/shares/${s.id}`, { to: [] })).status).toBe(400);
  expect((await call("PATCH", `/v1/groups/main/shares/${s.id}`, { ownerId: "keiri" })).status).toBe(400);
  expect((await call("DELETE", `/v1/groups/other/shares/${s.id}`)).status).toBe(404);
  expect((await call("GET", "/v1/groups/other/files")).status).toBe(404);
  expect((await call("GET", "/v1/groups/main/files?path=../../mail")).status).toBe(400);

  expect((await call("POST", "/v1/groups/main/files/move", { from: "請求書.txt", to: "7月" })).json).toEqual({ path: "7月" });
  expect(await seen("keiri")).toEqual({ read: [], write: [join(root, "_shared/main/7月")] });
  expect((await call("DELETE", `/v1/groups/main/shares/${s.id}`)).status).toBe(204);
  expect(existsSync(join(root, "_shared/main/7月"))).toBe(false);
  expect(await seen("keiri")).toBeNull();
  expect(existsSync(join(root, "mail/mail-attachments/請求書.txt"))).toBe(true);
});
