import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { estimateTokens, invalid, ToolRunner, toolCallName, truncateText, type Stores, type ToolContext, type ToolDriver, type ToolResult, type ToolSpec } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { basicTools } from "@karakuri/tools-basic";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const cfg: ServerConfig = {
  host: "127.0.0.1",
  port: 0,
  dataDir: "/nonexistent",
  dbPath: ":memory:",
  logLevel: "error",
  secretKey: Buffer.alloc(32),
  publicUrls: [ORIGIN],
  oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
  webDir: "/nonexistent",
  localProviders: [],
};
const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

describe("truncateText", () => {
  it("keeps short text as is, and the head and tail of long text", () => {
    expect(truncateText("短い", 500)).toBe("短い");
    const long = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    const cut = truncateText(long, 800);
    expect(cut.startsWith("line 0\nline 1\n")).toBe(true);
    expect(cut.endsWith("\nline 4999")).toBe(true);
    expect(cut).toContain(`全 ${long.length.toLocaleString("en-US")} 文字`);
    expect(estimateTokens(cut)).toBeLessThanOrEqual(800);
  });

  it("never splits surrogate pairs", () => {
    for (let pad = 0; pad < 4; pad++) {
      for (const max of [500, 501, 502, 503]) expect(truncateText("a".repeat(pad) + "😀".repeat(3000), max)).not.toMatch(/[\ud800-\udfff]/u);
    }
  });
});

describe("toolCallName", () => {
  it("is stable and fits provider limits", () => {
    expect(toolCallName("basic", "current_time", false)).toBe("current_time");
    expect(toolCallName("freee", "list_deals", true)).toBe("freee__list_deals");
    const names = [toolCallName("x", "a.b", true), toolCallName("x", "a/b", true), toolCallName("x", "n".repeat(90), true)];
    for (const n of names) expect(n).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(new Set(names).size).toBe(3);
  });
});

describe("ToolRunner", () => {
  const ctx = (o: Partial<ToolContext> = {}): ToolContext => ({ runId: "r", sessionId: "s", callId: "c", ...o });
  const spec = (execute: ToolSpec["execute"], o: Partial<ToolSpec> = {}): ToolSpec => ({ name: "t", description: "", inputSchema: {}, execute, ...o });
  const make = (window: number, stores = createMemoryStores()) =>
    ({ stores, runner: new ToolRunner({ outputs: stores.toolOutputs, ids: { next: (p) => `${p}_${Math.random()}` }, clock: { now: () => new Date() }, logger: silent }, window) });
  const size = (r: ToolResult) => r.content.reduce((n, c) => n + (c.type === "text" ? estimateTokens(c.text) : 1500), 0);

  it("limits each result and the total of a run, and keeps the full text", async () => {
    const { runner, stores } = make(32_768);
    const body = "あ".repeat(20_000);
    const tool = runner.wrap(spec(async () => ({ ...text(body), details: { big: body } })));
    const sizes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await tool.execute({}, ctx({ callId: `c${i}` }));
      expect(r.details).toBeUndefined();
      sizes.push(size(r));
    }
    expect(Math.max(...sizes)).toBeLessThanOrEqual(3276);
    expect(sizes[0]).toBeGreaterThan(3000);
    expect(sizes[5]).toBeLessThanOrEqual(500);
    expect(sizes[5]).toBeGreaterThan(300);
    expect((await stores.toolOutputs.get(runner.resultMeta.get("c0")!.fullOutputId!))?.text).toBe(body);
  });

  it("drops the link when a reused callId is not truncated, and survives failing storage", async () => {
    const { runner, stores } = make(32_768);
    let body = "あ".repeat(9000);
    const tool = runner.wrap(spec(async () => text(body)));
    await tool.execute({}, ctx());
    expect(!!runner.resultMeta.get("c")?.fullOutputId).toBe(true);
    body = "短い";
    expect(await tool.execute({}, ctx())).toEqual(text("短い"));
    expect(!!runner.resultMeta.get("c")?.fullOutputId).toBe(false);
    stores.toolOutputs.save = async () => Promise.reject(new Error("disk full"));
    body = "あ".repeat(9000);
    expect((await tool.execute({}, ctx())).isError).toBeUndefined();
    expect(!!runner.resultMeta.get("c")?.fullOutputId).toBe(false);
  });

  it("lets a tool read only files of the same conversation", async () => {
    const stores = createMemoryStores();
    const runner = new ToolRunner({ outputs: stores.toolOutputs, files: stores.toolFiles, ids: { next: (p) => `${p}_${Math.random()}` }, clock: { now: () => new Date() }, logger: silent }, 32_768);
    await stores.toolFiles.save({ id: "f1", sessionId: "other", name: "x.png", mimeType: "image/png", data: new Uint8Array([1]), createdAt: "" });
    await stores.toolFiles.save({ id: "f2", sessionId: "s", name: "y.png", mimeType: "image/png", data: new Uint8Array([2]), createdAt: "" });
    let got: unknown[] = [];
    await runner.wrap(spec(async (_a, c) => ((got = [await c.file?.("f1"), (await c.file?.("f2"))?.name]), text("ok")))).execute({}, ctx());
    expect(got).toEqual([undefined, "y.png"]);
  });

  it("gives an ID to images in a result, even when they do not fit", async () => {
    const stores = createMemoryStores();
    const runner = new ToolRunner({ outputs: stores.toolOutputs, files: stores.toolFiles, ids: { next: (p) => `${p}_${Math.random()}` }, clock: { now: () => new Date() }, logger: silent }, 4_000);
    const image = { type: "image" as const, mimeType: "image/png", data: Buffer.from([1, 2]).toString("base64") };
    const r = await runner.wrap(spec(async () => ({ content: [image] }))).execute({}, ctx());
    expect(r.content.some((c) => c.type === "image")).toBe(false);
    const id = JSON.stringify(r.content).match(/画像の ID: (file_[\d.]+)/)![1]!;
    expect(await stores.toolFiles.get(id)).toMatchObject({ sessionId: "s", mimeType: "image/png" });
    const failed = await runner.wrap(spec(async () => ({ content: [{ type: "text", text: "x" }, image], isError: true }))).execute({}, ctx());
    expect(JSON.stringify(failed.content)).not.toContain("画像の ID");
  });

  it("keeps a parts result for the card only, cleaned, and never for failures", async () => {
    const { runner } = make(32_768);
    const ui = { title: "表", refreshSeconds: 10, blocks: [{ type: "stats", items: [{ label: "数", value: 3 }] }, { type: "nope" }] } as any;
    const r = await runner.wrap(spec(async () => ({ ...text("結果"), ui }))).execute({}, ctx());
    expect(r).not.toHaveProperty("ui");
    expect(r.content).toEqual([{ type: "text", text: "結果" }, { type: "text", text: expect.stringContaining("画面の部品") }]);
    expect(runner.resultMeta.get("c")?.ui).toEqual({ title: "表", blocks: [{ type: "stats", items: [{ label: "数", value: "3" }] }] });

    await runner.wrap(spec(async () => ({ ...text("失敗"), isError: true, ui }))).execute({}, ctx({ callId: "e" }));
    expect(runner.resultMeta.get("e")?.ui).toBeUndefined();
    // 空になったもの、大きすぎるものは残さない
    const empty = await runner.wrap(spec(async () => ({ ...text("x"), ui: { blocks: [{ type: "nope" }] } as any }))).execute({}, ctx({ callId: "x" }));
    expect(empty.content).toHaveLength(1);
    expect(runner.resultMeta.get("x")?.ui).toBeUndefined();
    const big = { blocks: Array.from({ length: 50 }, () => ({ type: "text", text: "あ".repeat(10_000) })) };
    await runner.wrap(spec(async () => ({ ...text("x"), ui: big as any }))).execute({}, ctx({ callId: "b" }));
    expect(runner.resultMeta.get("b")?.ui).toBeUndefined();
  });

  it("drops images that do not fit", async () => {
    const { runner } = make(32_768);
    const image = { type: "image" as const, mimeType: "image/png", data: "x" };
    const r = await runner.wrap(spec(async () => ({ content: [{ type: "text", text: "hi" }, image, image, image] }))).execute({}, ctx());
    expect(r.content.filter((c) => c.type === "image")).toHaveLength(2);
    expect(r.content.at(-1)).toEqual({ type: "text", text: expect.stringContaining("画像 1 枚") });
  });

  it("returns on timeout and abort even if the tool ignores them", async () => {
    const { runner } = make(32_768);
    const hang = spec(() => new Promise(() => {}), { timeoutMs: 20 });
    expect(await runner.wrap(hang).execute({}, ctx())).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("終わりませんでした") }] });
    const ac = new AbortController();
    const p = runner.wrap({ ...hang, timeoutMs: 60_000 }).execute({}, ctx({ signal: ac.signal }));
    ac.abort();
    expect(await p).toMatchObject({ isError: true, content: [{ text: "中断しました" }] });
    const execute = vi.fn(async () => text("x"));
    expect(await runner.wrap(spec(execute)).execute({}, ctx({ signal: ac.signal }))).toMatchObject({ isError: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it("throttles updates to the tail", async () => {
    vi.useFakeTimers();
    try {
      const { runner } = make(32_768);
      const onUpdate = vi.fn();
      const p = runner
        .wrap(
          spec(async (_a, c) => {
            for (let i = 1; i <= 30; i++) {
              c.onUpdate!(text("x".repeat(i * 100)));
              await new Promise((r) => setTimeout(r, 100));
            }
            return text("done");
          }),
        )
        .execute({}, ctx({ onUpdate }));
      await vi.advanceTimersByTimeAsync(5000);
      expect(await p).toEqual(text("done"));
      expect(onUpdate.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(onUpdate.mock.calls.length).toBeLessThanOrEqual(4);
      for (const [u] of onUpdate.mock.calls) expect(u.content[0].text.length).toBeLessThanOrEqual(2000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("tools (%s)", (_name, makeStores: () => Stores) => {
  let faux: FauxProviderRegistration;
  let c: ReturnType<typeof createContainer>;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
  /** 中身をそのまま受け取る */
  let get: (path: string) => Promise<Response>;
  let names: string[];
  let down: boolean;
  const execute = vi.fn<ToolDriver["execute"]>();
  const close = vi.fn(async () => {});

  beforeEach(async () => {
    names = ["echo", "other"];
    down = false;
    execute.mockReset().mockImplementation(async (_p, tool) => text(`${tool} ok`));
    close.mockClear();
    const driver: ToolDriver = {
      kind: "fake",
      label: "テスト",
      description: "",
      multiple: true,
      fields: [{ name: "token", label: "トークン", type: "secret" }],
      parseConfig: (raw) => raw,
      checkSecret: (_name, value) => {
        if (value === "bad") throw invalid("形が正しくありません");
      },
      discover: async () => {
        if (down) throw new Error("接続できません");
        return names.map((name) => ({ name, description: `${name} の説明`, inputSchema: { type: "object", properties: {} }, defaultAction: "allow" }));
      },
      execute,
      close,
    };
    faux = registerFauxProvider({ api: "faux-tools", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(cfg, { stores: makeStores(), authSessions, logger: silent, toolDrivers: [basicTools(), driver] });
    const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    get = async (path) => app.request(path, { headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN } });
    call = async (method, path, body) => {
      const res = await app.request(path, {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const t = await res.text();
      let json: any;
      try {
        json = JSON.parse(t);
      } catch {}
      return { status: res.status, json, text: t };
    };
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-tools", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 20_000, maxTokens: 1000 });
    for (const id of ["chat", "alice"]) await call("POST", "/v1/agents", { id, name: id, modelId: "faux/faux-1" });
    expect((await call("POST", "/v1/tool-providers", { id: "svc", kind: "fake", name: "サービス" })).status).toBe(201);
    await call("POST", "/v1/tool-providers/svc/refresh");
  });
  afterEach(() => faux.unregister());

  const bind = (tools: unknown) => call("PUT", "/v1/bots/alice", { name: "alice", modelId: "faux/faux-1", ...(tools ? { tools } : {}) });
  const say = async (t: string) => {
    await call("POST", "/v1/bots/alice/chat/messages", { text: t });
    await vi.waitFor(async () => {
      expect(await c.stores.inbox.listOpen()).toEqual([]);
      expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
    });
    return (await call("GET", "/v1/bots/alice/chat/messages")).json.messages as any[];
  };
  const use = (name: string, args = {}) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  const toolNames = (ctx: any) => (ctx.tools ?? []).map((x: any) => x.name);

  it("manages providers without exposing secrets", async () => {
    expect((await call("GET", "/v1/tool-kinds")).json.map((k: any) => k.kind)).toEqual(["basic", "fake"]);
    expect((await call("POST", "/v1/tool-providers", { id: "b1", kind: "basic", name: "基本" })).status).toBe(201);
    expect((await call("POST", "/v1/tool-providers", { id: "b2", kind: "basic", name: "基本" })).status).toBe(409);
    expect((await call("POST", "/v1/tool-providers", { id: "svc", kind: "fake", name: "x" })).status).toBe(409);
    expect((await call("POST", "/v1/tool-providers", { id: "a__b", kind: "fake", name: "x" })).status).toBe(400);
    expect((await call("POST", "/v1/tool-providers", { id: "z", kind: "none", name: "x" })).status).toBe(400);

    expect((await call("PUT", "/v1/tool-providers/svc/secrets/nope", { value: "x" })).status).toBe(400);
    expect((await call("PUT", "/v1/tool-providers/svc/secrets/token", { value: "bad" })).status).toBe(400);
    expect(await c.stores.secrets.has("tool:svc:token")).toBe(false);
    expect((await call("PUT", "/v1/tool-providers/svc/secrets/token", { value: "himitsu" })).status).toBe(204);
    const got = await call("GET", "/v1/tool-providers/svc");
    expect(got.json).toMatchObject({ secrets: ["token"], tools: [{ name: "echo", callName: "svc__echo", tokens: expect.any(Number) }, {}] });
    expect(got.text + (await call("GET", "/v1/tool-providers")).text).not.toContain("himitsu");
    expect(close).toHaveBeenCalledWith("svc");

    expect((await bind([{ providerId: "svc", include: ["echo"] }])).status).toBe(200);
    expect((await call("DELETE", "/v1/tool-providers/svc")).status).toBe(409);
    await bind([]);
    expect((await call("DELETE", "/v1/tool-providers/svc")).status).toBe(204);
    expect(await c.stores.secrets.has("tool:svc:token")).toBe(false);
  });

  it("keeps the last list when the provider is down", async () => {
    down = true;
    const r = await call("POST", "/v1/tool-providers/svc/refresh");
    expect(r.status).toBe(200);
    expect(r.json.check.error).toBe("接続できません");
    expect(r.json.tools).toHaveLength(2);
    down = false;
    expect((await call("POST", "/v1/tool-providers/svc/refresh")).json.check.error).toBeUndefined();
  });

  it("validates bindings and keeps them when omitted", async () => {
    expect((await bind([{ providerId: "nope", include: [] }])).status).toBe(400);
    expect((await bind([{ providerId: "svc", include: ["echo"] }, { providerId: "svc", include: [] }])).status).toBe(400);
    expect((await bind([{ providerId: "svc" }])).status).toBe(400);
    const tools = [{ providerId: "svc", include: ["echo", "gone"] }];
    await bind(tools);
    expect((await bind(undefined)).json.tools).toEqual(tools);
  });

  it("passes only the selected tools and runs them", async () => {
    await bind([{ providerId: "svc", include: ["echo", "gone"] }]);
    names.push("added");
    await call("POST", "/v1/tool-providers/svc/refresh");
    await call("PUT", "/v1/tool-providers/svc/secrets/token", { value: "himitsu" });
    execute.mockImplementation(async (p, tool, _args, ctx) => text(`${tool} ${await p.secret("token")} ${ctx.agentId}`));
    const seen: any[] = [];
    faux.setResponses([(ctx: any) => (seen.push(toolNames(ctx)), use("svc__echo")), (ctx: any) => (seen.push(ctx.messages.at(-1).content[0].text), fauxAssistantMessage("済み"))]);
    const h = await say("使って");
    expect(seen).toEqual([["svc__echo"], "echo himitsu alice"]);
    expect(h.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
  });

  it("still replies when tools fail, are disabled, or are gone", async () => {
    await bind([{ providerId: "svc", include: ["echo"] }]);
    execute.mockRejectedValue(new Error("落ちています"));
    faux.setResponses([use("svc__echo"), fauxAssistantMessage("だめでした")]);
    let h = await say("1");
    expect(h.at(-2).parts[0]).toMatchObject({ isError: true, content: [{ text: "落ちています" }] });
    expect(h.at(-1).parts[0].text).toBe("だめでした");

    // 実行中に無効化された
    execute.mockReset();
    faux.setResponses([async () => (await call("PUT", "/v1/tool-providers/svc", { enabled: false }), use("svc__echo")), fauxAssistantMessage("使えません")]);
    h = await say("2");
    expect(h.at(-2).parts[0]).toMatchObject({ isError: true, content: [{ text: "この道具は今は使えません" }] });
    expect(execute).not.toHaveBeenCalled();

    let offered: string[] = [];
    const reply = (ctx: any) => ((offered = toolNames(ctx)), fauxAssistantMessage("はい"));
    faux.setResponses([reply]);
    expect((await say("3")).at(-1).parts[0].text).toBe("はい");
    expect(offered).toEqual([]);

    await c.stores.toolProviders.delete("svc");
    faux.setResponses([reply]);
    expect((await say("4")).at(-1).parts[0].text).toBe("はい");
  });

  it("stores the full text of a truncated result apart from what the model sees", async () => {
    await bind([{ providerId: "svc", include: ["echo"] }]);
    const body = `先頭${"あ".repeat(10_000)}まんなか${"い".repeat(10_000)}末尾`;
    for (const isError of [false, true]) {
      execute.mockResolvedValue({ ...text(body), isError });
      let seen = "";
      faux.setResponses([use("svc__echo"), (ctx: any) => ((seen = JSON.stringify(ctx.messages)), fauxAssistantMessage("済み"))]);
      const part = (await say("長い")).at(-2).parts[0];
      expect(part).toMatchObject({ isError, fullOutputId: expect.any(String) });
      expect(part.content[0].text).not.toContain("まんなか");
      expect(seen).not.toContain("まんなか");
      expect(seen).not.toContain("fullOutputId");
      const url = `/v1/tool-outputs/${part.fullOutputId}`;
      expect((await call("GET", url)).text).toBe(body);
      await call("POST", "/v1/bots/alice/chat/reset");
      expect((await call("GET", url)).status).toBe(404);
    }
  });

  it("keeps files a tool made apart from the conversation, and tells the model only their IDs", async () => {
    await bind([{ providerId: "svc", include: ["echo"] }]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    execute.mockResolvedValue({ ...text("作りました"), files: [{ name: "a.png", mimeType: "image/png", data: png }, { name: "b.svg", mimeType: "image/svg+xml", data: new TextEncoder().encode("<svg/>") }] });
    let seen = "";
    faux.setResponses([use("svc__echo"), (ctx: any) => ((seen = JSON.stringify(ctx.messages)), fauxAssistantMessage("済み"))]);
    const part = (await say("画像")).at(-2).parts[0];
    expect(part.files).toEqual([
      { id: expect.any(String), name: "a.png", mimeType: "image/png" },
      { id: expect.any(String), name: "b.svg", mimeType: "image/svg+xml" },
    ]);
    expect(seen).toContain(`a.png をユーザーに見せました（ID: ${part.files[0].id}）`);
    expect(seen).not.toContain("svg/>");

    const img = await get(`/v1/tool-files/${part.files[0].id}`);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(img.headers.get("content-disposition")).toMatch(/^inline/);
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(png);
    expect((await get(`/v1/tool-files/${part.files[0].id}?download`)).headers.get("content-disposition")).toMatch(/^attachment/);
    // 画像でないものは、その場では開かせない
    expect((await get(`/v1/tool-files/${part.files[1].id}`)).headers.get("content-type")).toBe("application/octet-stream");
    await call("POST", "/v1/bots/alice/chat/reset");
    expect((await get(`/v1/tool-files/${part.files[0].id}`)).status).toBe(404);
  });

  it("gives identical tool definitions regardless of selection order", async () => {
    const defs = async () => JSON.stringify((await c.tools.collect((await c.config.getAgent("alice"))!)).map((t) => [t.name, t.description, t.inputSchema]));
    await bind([{ providerId: "svc", include: ["other", "echo"] }]);
    const a = await defs();
    await bind([{ providerId: "svc", include: ["echo", "other"] }]);
    expect(await defs()).toBe(a);
  });

  it("always has the system tools; they can be disabled but not deleted", async () => {
    await c.tools.registerSystem();
    const basics = async () => (await call("GET", "/v1/tool-providers")).json.filter((p: any) => p.kind === "basic");
    expect(await basics()).toMatchObject([{ id: "basic", system: true, enabled: true, tools: [{ name: "current_time" }] }]);
    expect((await call("GET", "/v1/tool-providers/svc")).json.system).toBe(false);
    expect((await c.config.getAgent("alice")).tools).toEqual([]);
    expect((await call("DELETE", "/v1/tool-providers/basic")).status).toBe(409);
    await call("PUT", "/v1/tool-providers/basic", { enabled: false });
    await c.tools.registerSystem();
    expect(await basics()).toMatchObject([{ id: "basic", enabled: false }]);
  });

  it("tells the current time", async () => {
    await call("POST", "/v1/tool-providers", { id: "basic", kind: "basic", name: "基本の道具" });
    await call("POST", "/v1/tool-providers/basic/refresh");
    await bind([{ providerId: "basic", include: ["current_time"] }]);
    faux.setResponses([use("current_time", { timezone: "America/New_York" }), use("current_time", { timezone: "Mars/Base" }), fauxAssistantMessage("済み")]);
    const results = (await say("NY は何時？")).filter((m) => m.role === "tool").map((m) => m.parts[0]);
    expect(results[0].content[0].text).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-0[45]:00（.） America\/New_York$/);
    expect(results[1]).toMatchObject({ isError: true });
  });
});
