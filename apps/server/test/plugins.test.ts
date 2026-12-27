import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { invalid, type PluginRuntime, type ServerEvent } from "@karakuri/plugin-sdk";
import { PluginManager } from "@karakuri/plugins";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };

describe("plugins server integration", () => {
  let root: string;
  let faux: FauxProviderRegistration;
  let app: ReturnType<typeof createApp>;
  let token: string;
  let c: ReturnType<typeof createContainer>;
  let pm: PluginManager;
  let runtimeRef: PluginRuntime | undefined;
  let hookBlock = false;
  let hookThrow = false;
  let promptThrow = false;
  let executedCalls: { tool: string; args: unknown }[] = [];
  let executedOrigins: (string | undefined)[] = [];
  let pushedMessages: { target: unknown; title: string; body: string }[] = [];
  let receivedEvents: ServerEvent[] = [];
  let pageCount = 0;
  let pageMode: "ok" | "junk" | "throw" = "ok";
  let pageCtx: any;
  let cardActions: any[] = [];
  let modelReply: (ctx: any) => any;
  let lastModelCtx: any;

  const call = async (method: string, path: string, body?: unknown, opts: { auth?: boolean } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.auth !== false) {
      headers.cookie = `${SESSION_COOKIE}=${token}`;
      headers.origin = ORIGIN;
    }
    const res = await app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      text,
      json: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text,
    };
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "karakuri-srv-plugins-"));
    const uiDir = join(root, "home-ui");
    mkdirSync(join(uiDir, "ui"), { recursive: true });
    writeFileSync(join(uiDir, "ui", "index.html"), "<!doctype html><html><body>Hello Plugin UI</body></html>");
    writeFileSync(join(root, "secret-outside.txt"), "top-secret");

    hookBlock = false;
    hookThrow = false;
    promptThrow = false;
    executedCalls = [];
    executedOrigins = [];
    pushedMessages = [];
    receivedEvents = [];
    pageCount = 0;
    pageMode = "ok";
    lastModelCtx = undefined;
    modelReply = () => fauxAssistantMessage("了解しました");

    faux = registerFauxProvider({ api: "faux-plug", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    faux.setResponses(
      Array.from({ length: 40 }, () => (ctx: any) => {
        lastModelCtx = ctx;
        return modelReply(ctx);
      }) as any,
    );

    const stores = createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32));
    const authSessions = new MemoryAuthSessionStore();

    pm = new PluginManager({
      pluginsDir: join(root, "plugins"),
      configPath: join(root, "plugins.json"),
      dataDir: join(root, "plugin-data"),
      logger: silent,
      inline: [
        {
          dir: uiDir,
          allowedBots: ["alice"],
          manifest: {
            id: "demo",
            name: "Demo Plugin",
            version: "1.0.0",
            apiVersion: 1,
            entry: "./index.mjs",
            capabilities: ["tools", "prompts", "hooks", "push", "storage", "secrets", "http", "http:public", "bots:event", "bots:channel", "bots:read", "bots:post", "models", "tools:call", "events:read", "ui"],
            ui: {
              pages: [
                { id: "board", label: "ボード", entry: "./ui/index.html", placement: "sidebar" },
                { id: "status", label: "状態", kind: "parts", placement: "sidebar" },
              ],
              settingsTab: { label: "Demo設定", entry: "./ui/index.html" },
            },
          },
          plugin: {
            async setup(ctx) {
              ctx.logger.info("demo setup ok");
              await ctx.storage.kv.set("boot", true);
              ctx.registerToolDriver({
                kind: "demo",
                label: "Demo 機器",
                description: "テスト用機器操作",
                multiple: false,
                fields: [{ name: "token", label: "トークン", type: "secret" }],
                parseConfig: (r) => r,
                discover: async () => [
                  {
                    name: "control",
                    description: "機器を操作する",
                    inputSchema: { type: "object", properties: { domain: { type: "string" }, entity_id: { type: "string" } }, required: ["domain"] },
                    defaultAction: "allow",
                  },
                ],
                assess: (_tool, args) => {
                  const a = args as { domain?: string; entity_id?: string };
                  if (a.domain === "lock" || String(a.entity_id ?? "").startsWith("lock.")) {
                    return { atLeast: "deny", reasons: ["鍵の操作は禁止されています"] };
                  }
                  return undefined;
                },
                execute: async (_p, tool, args, ctx) => {
                  executedCalls.push({ tool, args });
                  executedOrigins.push(ctx.origin);
                  const ui = (args as { domain?: string }).domain === "sensor" ? { blocks: [{ type: "stats", items: [{ label: "温度", value: "22℃" }] }, { type: "buttons", buttons: [{ label: "x", action: "y" }] }] } : undefined;
                  return { content: [{ type: "text", text: `ok:${JSON.stringify(args)}` }], ...(ui ? { ui: ui as any } : {}) };
                },
              });
              ctx.registerPromptContributor({
                id: "ctx",
                contribute: async () => {
                  if (promptThrow) throw new Error("prompt exploded");
                  return "PLUGIN_PROMPT_MARKER";
                },
              });
              ctx.registerHookProvider({
                id: "guard",
                hooks: async () => ({
                  beforeToolCall: async () => {
                    if (hookThrow) throw new Error("hook exploded");
                    if (hookBlock) return { block: true, reason: "フックで止めました" };
                  },
                }),
              });
              ctx.registerPushSender({
                kind: "demo",
                parseTarget(raw) {
                  if (typeof raw.channel !== "string" || !raw.channel) throw invalid("channel が必要です");
                  return { key: raw.channel, target: { kind: "demo", channel: raw.channel } };
                },
                async send(device, msg) {
                  pushedMessages.push({ target: device.target, title: msg.title, body: msg.body });
                  return { status: "ok" };
                },
              });
              ctx.registerRoutes((r) => {
                r.get("/whoami", (c) => c.json({ sub: c.get("user").sub, via: c.get("authVia") }));
                // 本体の管理 API（/v1/plugins/:id/settings）と同じ名前でも作れる
                r.get("/settings", (c) => c.json({ own: true, cookie: c.req.header("cookie") ?? null, authorization: c.req.header("authorization") ?? null }));
              });
              pageCtx = ctx;
              const statusPage = (): any => {
                if (pageMode === "throw") throw new Error("page exploded");
                if (pageMode === "junk") {
                  return {
                    title: "x".repeat(500),
                    refreshSeconds: 1,
                    blocks: [
                      { type: "unknown", text: "?" },
                      { type: "image", url: "javascript:alert(1)" },
                      { type: "image", url: "https://example.com/a.png" },
                      { type: "text", text: "y".repeat(20_000) },
                      { type: "card", blocks: [{ type: "card", blocks: [{ type: "card", blocks: [{ type: "card", blocks: [{ type: "divider" }] }] }] }] },
                      { type: "table", columns: ["a"], rows: Array.from({ length: 600 }, () => ["1"]) },
                      { type: "form", id: "f", fields: [{ name: "key", label: "鍵", type: "secret" }, { name: "n", label: "名前", type: "text" }], values: { key: "leak", n: "ok" }, submit: { label: "送る", action: "save" } },
                      ...Array.from({ length: 300 }, () => ({ type: "divider" })),
                    ],
                  };
                }
                return {
                  title: "状態",
                  blocks: [
                    { type: "stats", items: [{ label: "回数", value: String(pageCount) }] },
                    { type: "buttons", buttons: [{ label: "増やす", action: "inc", style: "primary" }] },
                    { type: "toggle", label: "有効", value: pageCount % 2 === 1, action: "flip" },
                  ],
                };
              };
              ctx.registerPart("hello", (d) => [{ type: "text", text: `やあ、${(d as { name: string }).name}` }]);
              ctx.registerPart("broken", () => {
                throw new Error("だめ");
              });
              ctx.registerCardHandler((req) => {
                cardActions.push(req);
                return { toast: { text: "受け取りました" } };
              });
              ctx.registerPage("status", {
                render: statusPage,
                action: (req) => {
                  if (req.action === "inc") pageCount++;
                  if (req.action === "flip") pageCount += req.value ? 1 : 0;
                  if (req.action === "toast") return { ...statusPage(), toast: { text: "済み", kind: "success" } };
                  if (req.action === "bad") throw invalid("だめです");
                },
              });
              ctx.registerPublicRoutes(
                (r) => {
                  r.post("/hook", async (c) => {
                    const b = await c.req.json();
                    return c.json({ received: b });
                  });
                },
                { maxBodyBytes: 2048 },
              );
            },
            async start(rt) {
              runtimeRef = rt;
              rt.events.subscribe((e) => {
                receivedEvents.push(e);
              });
            },
          },
        },
      ],
    });
    pm.attachStores(stores);
    await pm.load();

    const cfg: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      dataDir: root,
      dbPath: ":memory:",
      logLevel: "error",
      secretKey: Buffer.alloc(32),
      publicUrls: [ORIGIN],
      oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
      webDir: "/nonexistent",
      localProviders: [],
    };
    c = createContainer(cfg, { stores, authSessions, logger: silent, plugins: pm, notifyDelayMs: 10 });
    await c.tools.registerSystem();
    await c.notifications.start();
    await c.bots.start();
    await pm.startAll();

    app = createApp({ ...c, plugins: pm, logger: silent, version: "test" });
    token = (await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000)).token;

    // テスト用プロバイダー・モデル・Bot を作成
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-plug", baseUrl: "http://faux.local" });
    await call("POST", "/v1/models", { id: "m1", providerId: "faux", modelId: "faux-1", contextWindow: 8000, maxTokens: 1000 });
    await call("POST", "/v1/tool-providers", { id: "demo", kind: "demo", name: "Demo" });
    await call("POST", "/v1/tool-providers/demo/refresh");
    await call("POST", "/v1/bots", {
      id: "alice",
      name: "アリス",
      modelId: "m1",
      tools: [{ providerId: "demo", include: ["control"] }],
    });
    await call("POST", "/v1/bots", {
      id: "bob",
      name: "ボブ",
      modelId: "m1",
    });
  });

  afterEach(async () => {
    await pm.stopAll();
    c.notifications.stop();
    faux.unregister();
    rmSync(root, { recursive: true, force: true });
  });

  it("exposes plugin status, ui entries, and logs via /v1/plugins", async () => {
    const res = await call("GET", "/v1/plugins");
    expect(res.status).toBe(200);
    expect(res.json.plugins).toHaveLength(1);
    expect(res.json.plugins[0]).toMatchObject({
      id: "demo",
      status: "active",
      registered: { toolDrivers: ["demo"], prompts: ["demo:ctx"], hooks: ["demo:guard"], pushSenders: ["demo"], http: true, httpPublic: true, websocket: false },
      ui: {
        pages: [
          { id: "board", label: "ボード", placement: "sidebar" },
          { id: "status", label: "状態", kind: "parts", placement: "sidebar" },
        ],
        settingsTab: { label: "Demo設定" },
      },
      uiEntries: { pages: { board: "ui/index.html" }, settingsTab: "ui/index.html" },
    });

    const logs = await call("GET", "/v1/plugins/demo/logs");
    expect(logs.status).toBe(200);
    expect(logs.json.logs.some((l: any) => l.message === "demo setup ok")).toBe(true);
  });

  it("serves parts pages, sends actions, cleans the returned blocks, and tells open screens to reload", async () => {
    const first = await call("GET", "/v1/plugins/demo/ui/status");
    expect(first.status).toBe(200);
    expect(first.json).toEqual({
      title: "状態",
      blocks: [
        { type: "stats", items: [{ label: "回数", value: "0" }] },
        { type: "buttons", buttons: [{ label: "増やす", action: "inc", style: "primary" }] },
        { type: "toggle", label: "有効", value: false, action: "flip" },
      ],
    });

    const after = await call("POST", "/v1/plugins/demo/ui/status", { action: "inc" });
    expect(after.status).toBe(200);
    expect(after.json.blocks[0].items[0].value).toBe("1");
    expect((await call("POST", "/v1/plugins/demo/ui/status", { action: "flip", value: true })).json.blocks[2].value).toBe(false);
    expect((await call("POST", "/v1/plugins/demo/ui/status", { action: "toast" })).json.toast).toEqual({ text: "済み", kind: "success" });

    // プラグインのエラーは、ふつうのエラーになる
    expect((await call("POST", "/v1/plugins/demo/ui/status", { action: "bad" })).json.error).toMatchObject({ code: "invalid", message: "だめです" });
    expect((await call("POST", "/v1/plugins/demo/ui/status", {})).status).toBe(400);
    pageMode = "throw";
    const failed = await call("GET", "/v1/plugins/demo/ui/status");
    expect(failed.status).toBe(502);
    expect(failed.json.error.message).toContain("page exploded");

    // HTML のページや、ないページは 404
    expect((await call("GET", "/v1/plugins/demo/ui/board")).status).toBe(404);
    expect((await call("GET", "/v1/plugins/nope/ui/status")).status).toBe(404);
    expect((await call("GET", "/v1/plugins/demo/ui/status", undefined, { auth: false })).status).toBe(401);

    pageMode = "junk";
    const junk = (await call("GET", "/v1/plugins/demo/ui/status")).json;
    expect(junk.title).toHaveLength(200);
    expect(junk.refreshSeconds).toBe(5);
    expect(junk.blocks[0]).toEqual({ type: "image", url: "https://example.com/a.png" });
    expect(junk.blocks[1].text).toHaveLength(10_000);
    // 3 段目のカードの中のカードは捨てる
    expect(junk.blocks[2]).toEqual({ type: "card", blocks: [{ type: "card", blocks: [{ type: "card", blocks: [] }] }] });
    expect(junk.blocks[3].rows).toHaveLength(500);
    expect(junk.blocks[4].values).toEqual({ n: "ok" });
    expect(junk.blocks.length).toBeLessThanOrEqual(200);

    // 変わったことを知らせる
    pageCtx.pageChanged("status");
    await new Promise((r) => setTimeout(r, 10));
    expect(receivedEvents).toContainEqual({ event: { type: "plugin.page.changed", pluginId: "demo", pageId: "status" } });
  });

  it("tells plugins what the user has seen on a screen", async () => {
    c.notifications.seen(["run_1"]);
    expect([runtimeRef!.events.seen("run_1"), runtimeRef!.events.seen("run_2")]).toEqual([true, false]);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    expect(runtimeRef!.events.seen("run_1")).toBe(false);
    now.mockRestore();
  });

  it("runs plugin tools with assess deny policy, prompt contributor, and fail-closed hooks", async () => {
    // 1. 照明操作は許可、鍵操作は assess で禁止される
    let turn = 0;
    modelReply = () => {
      turn++;
      if (turn === 1) {
        return fauxAssistantMessage([fauxToolCall("control", { domain: "light", entity_id: "light.living" }), fauxToolCall("control", { domain: "lock", entity_id: "lock.front" })], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage("完了");
    };
    await call("POST", "/v1/bots/alice/chat/messages", { text: "照明と鍵を操作して" });
    await vi.waitFor(async () => {
      const { messages } = (await call("GET", "/v1/bots/alice/chat/messages")).json;
      expect(messages.some((m: any) => m.role === "assistant" && m.parts.some((p: any) => p.text === "完了"))).toBe(true);
    });
    expect(lastModelCtx.systemPrompt).toContain("PLUGIN_PROMPT_MARKER");
    // 照明だけ実行され、鍵は実行されていない
    expect(executedCalls).toEqual([{ tool: "control", args: { domain: "light", entity_id: "light.living" } }]);

    // 2. PromptContributor が例外を投げても Bot は止まらない
    promptThrow = true;
    turn = 0;
    modelReply = () => fauxAssistantMessage("プロンプト失敗しても返答");
    await call("POST", "/v1/bots/alice/chat/messages", { text: "こんにちは" });
    await vi.waitFor(async () => {
      const { messages } = (await call("GET", "/v1/bots/alice/chat/messages")).json;
      expect(messages.some((m: any) => m.role === "assistant" && m.parts.some((p: any) => p.text === "プロンプト失敗しても返答"))).toBe(true);
    });
    promptThrow = false;

    // 3. HookProvider の例外時は安全側（ブロック）に倒れる
    hookThrow = true;
    executedCalls = [];
    turn = 0;
    modelReply = () => {
      turn++;
      if (turn === 1) return fauxAssistantMessage([fauxToolCall("control", { domain: "light", entity_id: "light.kitchen" })], { stopReason: "toolUse" });
      return fauxAssistantMessage("止まりました");
    };
    await call("POST", "/v1/bots/alice/chat/messages", { text: "キッチン電気" });
    await vi.waitFor(async () => {
      const { messages } = (await call("GET", "/v1/bots/alice/chat/messages")).json;
      expect(messages.some((m: any) => m.role === "assistant" && m.parts.some((p: any) => p.text === "止まりました"))).toBe(true);
    });
    expect(executedCalls).toHaveLength(0);
  });

  it("keeps parts from a plugin tool result for the card, out of what the model reads", async () => {
    let turn = 0;
    modelReply = () => {
      turn++;
      if (turn === 1) return fauxAssistantMessage([fauxToolCall("control", { domain: "sensor", entity_id: "sensor.room" })], { stopReason: "toolUse" });
      return fauxAssistantMessage("見ました");
    };
    await call("POST", "/v1/bots/alice/chat/messages", { text: "温度は？" });
    let messages: any[] = [];
    await vi.waitFor(async () => {
      messages = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages;
      expect(messages.some((m: any) => m.role === "assistant" && m.parts.some((p: any) => p.text === "見ました"))).toBe(true);
    });
    const result = messages.flatMap((m: any) => m.parts).find((p: any) => p.type === "toolResult");
    expect(result.ui).toEqual({ blocks: [{ type: "stats", items: [{ label: "温度", value: "22℃" }] }, { type: "buttons", buttons: [{ label: "x", action: "y" }] }] });
    // モデルには文字だけ
    expect(JSON.stringify(lastModelCtx.messages)).not.toContain("22℃");
  });

  it("mounts authed and public plugin HTTP routes with auth, no-store, and body limit", async () => {
    // 認証付きルート：未ログインは 401
    expect((await call("GET", "/v1/plugins/demo/api/whoami", undefined, { auth: false })).status).toBe(401);
    const authed = await call("GET", "/v1/plugins/demo/api/whoami");
    expect(authed.status).toBe(200);
    expect(authed.json).toEqual({ sub: "u1", via: "session" });

    // 公開ルート：未ログインで 200 & Cache-Control: no-store
    const pub = await call("POST", "/webhooks/plugins/demo/hook", { ping: 1 }, { auth: false });
    expect(pub.status).toBe(200);
    expect(pub.headers.get("cache-control")).toBe("no-store");
    expect(pub.json).toEqual({ received: { ping: 1 } });

    // 公開ルートのボディ上限（2048 バイト）を超えると 400
    const tooBig = await call("POST", "/webhooks/plugins/demo/hook", JSON.stringify({ data: "x".repeat(3000) }), { auth: false });
    expect(tooBig.status).toBe(400);

    // Content-Length のない分割送信でも、上限を超えた時点で断る
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulled++;
        if (pulled > 100) return ctrl.close();
        ctrl.enqueue(new Uint8Array(1024).fill(120));
      },
    });
    const chunked = await app.request(new Request("http://localhost/webhooks/plugins/demo/hook", { method: "POST", body: stream, duplex: "half" } as RequestInit));
    expect(chunked.status).toBe(400);
    expect(pulled).toBeLessThan(10);
  });

  it("keeps plugin API under /api, apart from the management API, and does not pass the session to plugins", async () => {
    const own = await call("GET", "/v1/plugins/demo/api/settings");
    expect(own.status).toBe(200);
    expect(own.json).toEqual({ own: true, cookie: null, authorization: null });
    // 前の置き場所には、もうプラグインのルートはない
    expect((await call("GET", "/v1/plugins/demo/whoami")).status).toBe(404);
  });

  it("delivers plugin events with external wrapping, dedupe, and hourly rate limit", async () => {
    expect(runtimeRef).toBeDefined();
    const first = await runtimeRef!.bots.deliverEvent({
      botId: "alice",
      sourceName: "Tile",
      instruction: "帰宅を知らせて",
      payload: "玄関に到着",
      dedupeKey: "ev-1",
    });
    expect(first.accepted).toBe(true);

    // 同じ dedupeKey は弾かれる
    const dup = await runtimeRef!.bots.deliverEvent({
      botId: "alice",
      sourceName: "Tile",
      payload: "玄関に到着",
      dedupeKey: "ev-1",
    });
    expect(dup).toEqual({ accepted: false, reason: "duplicate" });

    await vi.waitFor(async () => {
      const { messages } = (await call("GET", "/v1/bots/alice/chat/messages")).json;
      const evMsg = messages.find((m: any) => m.role === "user" && m.author?.type === "event" && m.author.pluginId === "demo");
      expect(evMsg).toBeDefined();
      expect(evMsg.parts[0].text).toContain("外部の文章");
      expect(evMsg.parts[0].text).toContain("玄関に到着");
    });

    // 1 時間 20 回上限（既に 1 回送信済み → あと 19 回通って 21 回目で rate_limited）
    for (let i = 0; i < 19; i++) {
      const r = await runtimeRef!.bots.deliverEvent({ botId: "alice", sourceName: "Tile", payload: `m${i}` });
      expect(r.accepted).toBe(true);
    }
    const over = await runtimeRef!.bots.deliverEvent({ botId: "alice", sourceName: "Tile", payload: "overflow" });
    expect(over).toEqual({ accepted: false, reason: "rate_limited" });
  });

  it("enforces allowedBots on sendChannelMessage and streams events to subscribers", async () => {
    // bob は allowedBots に含まれないので拒否
    const denied = await runtimeRef!.bots.sendChannelMessage({
      botId: "bob",
      channelName: "Telegram",
      channelId: "chat-1",
      senderId: "tg-1",
      text: "やあ",
    });
    expect(denied).toEqual({ accepted: false, reason: "not_allowed" });

    // alice は許可されているので実行され、イベント購読者にも届く
    modelReply = () => fauxAssistantMessage("Telegram から受信しました");
    const ok = await runtimeRef!.bots.sendChannelMessage({
      botId: "alice",
      channelName: "Telegram",
      channelId: "chat-1",
      senderId: "tg-1",
      senderName: "太郎",
      text: "おはよう",
      dedupeKey: "msg-1",
    });
    expect(ok.accepted).toBe(true);

    // 重複送信は弾かれる
    const dup = await runtimeRef!.bots.sendChannelMessage({
      botId: "alice",
      channelName: "Telegram",
      channelId: "chat-1",
      senderId: "tg-1",
      text: "おはよう",
      dedupeKey: "msg-1",
    });
    expect(dup).toEqual({ accepted: false, reason: "duplicate" });

    await vi.waitFor(() => {
      expect(receivedEvents.some((e) => e.event.type === "run.completed")).toBe(true);
    });
    const { messages } = (await call("GET", "/v1/bots/alice/chat/messages")).json;
    const chMsg = messages.find((m: any) => m.author?.type === "channel");
    expect(chMsg?.author).toMatchObject({ type: "channel", pluginId: "demo", name: "Telegram", senderName: "太郎" });
  });

  it("reads only allowed Bots' conversations as text, newest page first", async () => {
    let turn = 0;
    modelReply = () => {
      turn++;
      if (turn === 1) return fauxAssistantMessage([fauxToolCall("control", { domain: "light" })], { stopReason: "toolUse" });
      return fauxAssistantMessage("つけました");
    };
    await call("POST", "/v1/bots/alice/chat/messages", { text: "電気をつけて" });
    await vi.waitFor(async () => {
      const { messages } = await runtimeRef!.bots.history("alice");
      expect(messages.at(-1)?.text).toBe("つけました");
    });
    const { messages, hasMore } = await runtimeRef!.bots.history("alice");
    expect(hasMore).toBe(false);
    // 道具の結果は返さず、道具を使った返信には名前だけを付ける
    expect(messages.map((m) => [m.author.type, m.text, m.tools])).toEqual([
      ["user", "電気をつけて", undefined],
      ["assistant", "", ["control"]],
      ["assistant", "つけました", undefined],
    ]);

    // 件数を絞ると新しい方から返し、続きは before で読める
    const last = await runtimeRef!.bots.history("alice", { limit: 1 });
    expect(last.messages.map((m) => m.text)).toEqual(["つけました"]);
    expect(last.hasMore).toBe(true);
    const prev = await runtimeRef!.bots.history("alice", { limit: 5, before: last.messages[0]!.id });
    expect(prev.messages.map((m) => m.text)).toEqual(["電気をつけて", ""]);
    expect(prev.hasMore).toBe(false);

    // プラグインの知らせは、本人以外の文として印が付く
    modelReply = () => fauxAssistantMessage("受け取りました");
    await runtimeRef!.bots.deliverEvent({ botId: "alice", sourceName: "Tile", payload: "玄関に到着" });
    await vi.waitFor(async () => {
      const { messages: m } = await runtimeRef!.bots.history("alice", { limit: 2 });
      expect(m[0]?.author).toEqual({ type: "event", name: "Tile", pluginId: "demo", external: true });
    });

    // allowedBots にない Bot は読めない
    await expect(runtimeRef!.bots.history("bob")).rejects.toThrow(/allowedBots/);
    await expect(runtimeRef!.bots.history("alice", { limit: 0 })).rejects.toThrow(/limit/);
  });

  it("posts a message as an allowed bot without running its model", async () => {
    const post = (o: object = {}) => runtimeRef!.bots.post({ botId: "alice", sourceName: "外", text: "調べ終わりました", ...o });
    expect(await post({ botId: "bob" })).toEqual({ accepted: false, reason: "not_allowed" });
    await expect(post({ text: " " })).rejects.toThrow();
    const calls = faux.state.callCount;
    expect(await post({ dedupeKey: "k" })).toMatchObject({ accepted: true });
    expect(await post({ dedupeKey: "k" })).toEqual({ accepted: false, reason: "duplicate" });
    expect(faux.state.callCount).toBe(calls);
    expect((await runtimeRef!.bots.history("alice")).messages.at(-1)).toMatchObject({ text: "調べ終わりました", author: { type: "event", pluginId: "demo", external: true } });
    for (let i = 0; i < 59; i++) await post();
    expect(await post()).toEqual({ accepted: false, reason: "rate_limited" });
  });

  it("posts a notice that is neither unread nor shown to the model", async () => {
    const { bots } = runtimeRef!;
    const state = async () => (await call("GET", "/v1/bots/alice")).json.state;
    const last = async () => (await call("GET", "/v1/bots/alice/chat/messages")).json.messages.at(-1);
    const post = (o: object = {}) => bots.post({ botId: "alice", sourceName: "外", text: "目標が更新されました", notice: true, ...o });
    // 見た目は、発言のカードと同じ部品で変えられる
    const styled = { blocks: [{ type: "part" as const, name: "hello", data: { name: "花音" }, fallback: "x" }] };
    await expect(post({ card: { ...styled, waiting: true } })).rejects.toThrow(/notice/);
    const s = (await post({ card: styled })) as { messageId: string };
    expect((await last()).meta).toEqual({ notice: true, card: { blocks: [{ type: "text", text: "やあ、花音" }] } });
    await bots.update({ botId: "alice", messageId: s.messageId, card: { ...styled, waiting: true } });
    expect((await state()).asking).toBeUndefined();
    for (let i = 0; i < 59; i++) expect(await post()).toMatchObject({ accepted: true });
    expect(await post()).toEqual({ accepted: false, reason: "rate_limited" });
    expect((await last()).meta).toEqual({ notice: true });
    expect((await state()).unread).toBe(false);
    expect((await bots.history("alice")).messages).toEqual([]);

    // 発言の回数は減らない。後からお知らせに変えられる
    const r = await bots.post({ botId: "alice", sourceName: "外", text: "生のデータ" });
    expect((await state()).unread).toBe(true);
    expect(await bots.update({ botId: "alice", messageId: (r as { messageId: string }).messageId, text: "短い知らせ", notice: true })).toBe(true);
    expect(await last()).toMatchObject({ parts: [{ text: "短い知らせ" }], meta: { notice: true } });
    modelReply = () => fauxAssistantMessage("了解");
    await call("POST", "/v1/bots/alice/chat/messages", { text: "ねえ" });
    await vi.waitFor(async () => expect((await bots.history("alice")).messages.at(-1)?.text).toBe("了解"));
    expect(JSON.stringify(lastModelCtx.messages)).not.toMatch(/目標が更新|短い知らせ/);
  });

  it("posts notices and urgent cards while the bot is still running, and keeps them from the model", async () => {
    const { bots } = runtimeRef!;
    let finish = () => {};
    const held = new Promise<void>((ok) => (finish = ok));
    modelReply = (async () => (await held, fauxAssistantMessage("済みました"))) as never;
    await call("POST", "/v1/bots/alice/chat/messages", { text: "お願い" });
    await vi.waitFor(async () => expect((await call("GET", "/v1/bots/alice")).json.state.running).toBe(true));
    const post = (o: object) => bots.post({ botId: "alice", sourceName: "外", text: "x", ...o });
    const later = post({ text: "後の発言" });
    await post({ text: "お知らせ", notice: true });
    await post({ text: "確認が要ります", now: true, card: { waiting: true, blocks: [{ type: "text", text: "許可？" }] } });
    const texts = async () => (await call("GET", "/v1/bots/alice/chat/messages")).json.messages.map((m: any) => m.parts[0].text);
    expect(await texts()).toEqual(["お願い", "お知らせ", "確認が要ります"]);
    expect((await call("GET", "/v1/bots/alice")).json.state).toMatchObject({ running: true, asking: true });
    finish();
    await later;
    expect(await texts()).toEqual(["お願い", "お知らせ", "確認が要ります", "済みました", "後の発言"]);
    modelReply = () => fauxAssistantMessage("了解");
    await call("POST", "/v1/bots/alice/chat/messages", { text: "ねえ" });
    await vi.waitFor(async () => expect((await texts()).at(-1)).toBe("了解"));
    expect(JSON.stringify(lastModelCtx.messages)).toContain("後の発言");
    expect(JSON.stringify(lastModelCtx.messages)).not.toMatch(/お知らせ|確認が要ります/);
  });

  it("keeps files attached to a card and lets the user download them", async () => {
    const { bots } = runtimeRef!;
    const fileOf = async () => (await call("GET", "/v1/bots/alice/chat/messages")).json.messages.at(-1).meta.card.blocks.find((b: any) => b.type === "file");
    const file = (o: object = {}) => ({ type: "file" as const, name: "a.sh", mimeType: "text/x-sh", data: Buffer.from("echo 1").toString("base64"), ...o });
    const post = (blocks: any[]) => bots.post({ botId: "alice", sourceName: "外", text: "ファイル", card: { blocks } });
    const r = (await post([{ type: "card", blocks: [{ type: "text", text: "x" }] }, file()])) as { messageId: string };
    const saved = await fileOf();
    expect(saved).toEqual({ type: "file", id: expect.stringMatching(/^file_/), name: "a.sh", mimeType: "text/x-sh", size: 6 });
    const res = await app.request(`/v1/tool-files/${saved.id}`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
    expect(await res.text()).toBe("echo 1");
    expect(res.headers.get("content-disposition")).toContain("attachment");

    // 前のカードを渡して書き換えても、ファイルは残る。知らない ID は受け付けない
    const { card } = (await bots.posted("alice")).messages[0]!;
    await bots.update({ botId: "alice", messageId: r.messageId, card: card! });
    expect(await fileOf()).toEqual(saved);
    await post([{ type: "text", text: "y" }, { ...saved, id: "file_other" }]);
    expect(await fileOf()).toBeUndefined();
    // 動画のような大きいものも受け付ける
    await post([file({ data: Buffer.alloc(24 * 1024 * 1024).toString("base64") })]);
    expect((await fileOf()).size).toBe(24 * 1024 * 1024);
  });

  it("shows a card under a posted message, routes its buttons, and lets the plugin rewrite or remove it", async () => {
    cardActions = [];
    const { bots } = runtimeRef!;
    const last = async () => (await call("GET", "/v1/bots/alice/chat/messages")).json.messages.at(-1);
    const asking = async () => (await call("GET", "/v1/bots")).json.find((b: any) => b.id === "alice").state.asking;
    const press = (id: string, req: object) => call("POST", `/v1/messages/${id}/card`, req);
    const calls = faux.state.callCount;
    const r = await bots.post({
      botId: "alice",
      sourceName: "外",
      text: "どうしますか？",
      card: {
        waiting: true,
        blocks: [
          { type: "part", name: "hello", data: { name: "花音" }, fallback: "x" },
          { type: "card", blocks: [{ type: "part", name: "broken", fallback: "代わりの文" }, { type: "part", name: "none/x", fallback: "ない" }] },
          { type: "buttons", buttons: [{ label: "許可", action: "ok" }] },
          { type: "choices", options: ["はい", "いいえ", "はい", "長".repeat(201)] },
        ],
      },
    });
    const id = (r as { messageId: string }).messageId;
    expect((await last()).meta.card).toEqual({
      waiting: true,
      blocks: [
        { type: "text", text: "やあ、花音" },
        { type: "card", blocks: [{ type: "text", text: "代わりの文" }, { type: "text", text: "ない" }] },
        { type: "buttons", buttons: [{ label: "許可", action: "ok" }] },
        { type: "choices", options: ["はい", "いいえ"] },
      ],
    });
    expect(await asking()).toBe(true);

    // プラグインに渡るのは、カードにある操作だけ
    expect((await press(id, { action: "ok" })).json).toEqual({ toast: { text: "受け取りました" } });
    expect(cardActions).toEqual([{ action: "ok", botId: "alice", messageId: id }]);
    for (const bad of [{ action: "other" }, { say: "許可" }, { action: "はい" }]) expect((await press(id, bad)).status).toBe(409);
    expect((await press("none", { action: "ok" })).status).toBe(404);
    expect((await call("POST", `/v1/messages/${id}/card`, { action: "ok" }, { auth: false })).status).toBe(401);
    expect(faux.state.callCount).toBe(calls);

    // 見えている文字を、本人の発言として送る。送った後は押せない
    modelReply = () => fauxAssistantMessage("了解");
    expect((await press(id, { say: "はい" })).status).toBe(200);
    await vi.waitFor(async () => expect((await bots.history("alice")).messages.at(-1)?.text).toBe("了解"));
    expect((await bots.history("alice")).messages.map((m) => [m.author.type, m.text])).toEqual([["event", "どうしますか？"], ["user", "はい"], ["assistant", "了解"]]);
    const card = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages[0].meta.card;
    expect(card.blocks.slice(-2)).toEqual([{ type: "buttons", buttons: [{ label: "許可", action: "ok" }] }, { type: "choices", options: ["はい", "いいえ"], answer: "はい", closed: true }]);
    expect(await asking()).toBeUndefined();
    expect((await press(id, { say: "はい" })).status).toBe(409);
    expect(JSON.stringify(lastModelCtx.messages)).not.toContain("やあ、花音"); // カードはモデルに渡さない

    // 書き換えても、並びは変わらない
    expect(await bots.update({ botId: "alice", messageId: id, text: "済み", card: null })).toBe(true);
    expect((await bots.posted("alice")).messages).toEqual([{ id, text: "済み", at: expect.any(String) }]);
    const first = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages[0];
    expect([first.id, first.meta]).toEqual([id, {}]);
    const own = (await call("GET", "/v1/bots/alice/chat/messages")).json.messages[1].id;
    expect(await bots.remove("alice", own)).toBe(false); // 自分が足したものだけ
    expect(await bots.remove("alice", id)).toBe(true);
    expect(await bots.remove("alice", id)).toBe(false);
    expect((await bots.posted("alice")).messages).toEqual([]);
    expect(receivedEvents.map((e) => e.event.type)).toEqual(expect.arrayContaining(["message.updated", "message.removed"]));
    await expect(bots.post({ botId: "alice", sourceName: "外", text: "x", card: { blocks: [] } })).rejects.toThrow(/部品/);
  });

  it("closes only the pressed choices, says which question was answered, and sets reactions", async () => {
    const { bots } = runtimeRef!;
    const list = async () => (await call("GET", "/v1/bots/alice/chat/messages")).json.messages as any[];
    const ask = async (text: string, ...options: string[][]) =>
      ((await bots.post({ botId: "alice", sourceName: "外", text, card: { waiting: true, blocks: options.map((o) => ({ type: "choices" as const, options: o })) } })) as { messageId: string }).messageId;
    const card = async (id: string) => (await list()).find((m) => m.id === id).meta.card;
    const settled = (text: string) => vi.waitFor(async () => expect((await bots.history("alice")).messages.at(-1)?.text).toBe(text));
    let n = 0;
    modelReply = () => fauxAssistantMessage(`返事${++n}`);
    const a = await ask("ランキングに\n参加する？", ["する", "しない"]);
    const b = await ask("リストを見る？", ["見る", "しない"]);
    const c = await ask("2 つの質問", ["朝", "夜"], ["肉", "魚"]);

    expect((await call("POST", `/v1/messages/${a}/card`, { say: "しない" })).status).toBe(200);
    await settled("返事1");
    expect(await card(a)).toEqual({ blocks: [{ type: "choices", options: ["する", "しない"], answer: "しない", closed: true }] });
    expect(await card(b)).toEqual({ waiting: true, blocks: [{ type: "choices", options: ["見る", "しない"] }] });
    expect((await bots.history("alice")).messages.at(-2)!.text).toBe("> ランキングに 参加する？\n\nしない");

    // 1 枚に 2 つあれば、残りを待つ
    expect((await call("POST", `/v1/messages/${c}/card`, { say: "魚" })).status).toBe(200);
    await settled("返事2");
    expect(await card(c)).toEqual({ waiting: true, blocks: [{ type: "choices", options: ["朝", "夜"] }, { type: "choices", options: ["肉", "魚"], answer: "魚", closed: true }] });

    // 書いて答えたら、すべて閉じる
    await call("POST", "/v1/bots/alice/chat/messages", { text: "もういい" });
    await settled("返事3");
    for (const id of [b, c]) expect((await card(id)).waiting).toBeUndefined();

    const said = (await list()).findLast((m) => m.role === "user").id;
    expect(await bots.react("alice", said, ["😂", "だめ", "😂"])).toBe(true);
    expect((await list()).find((m) => m.id === said).meta.reactions).toEqual(["😂"]);
    expect(await bots.react("alice", said, [])).toBe(true);
    expect((await list()).find((m) => m.id === said).meta.reactions).toBeUndefined();
    expect(await bots.react("alice", "none", ["😂"])).toBe(false);
    expect(await bots.react("bob", said, ["😂"])).toBe(false);
  });

  it("lets plugins list registered models and call one once", async () => {
    const models = await runtimeRef!.models.list();
    expect(models).toEqual([expect.objectContaining({ id: "m1", providerId: "faux", contextWindow: 8000, maxTokens: 1000 })]);

    modelReply = (ctx: any) => fauxAssistantMessage(`返答:${ctx.systemPrompt}`);
    const r = await runtimeRef!.models.generate({ modelId: "m1", system: "短く", text: "要約して" });
    expect(r).toEqual({ text: "返答:短く", truncated: false });
    // 道具は渡さない
    expect(lastModelCtx.tools ?? []).toHaveLength(0);

    await expect(runtimeRef!.models.generate({ modelId: "nope", text: "x" })).rejects.toThrow(/見つかりません/);
    await expect(runtimeRef!.models.generate({ modelId: "m1", text: "x", maxTokens: 0 })).rejects.toThrow(/maxTokens/);
    await expect(runtimeRef!.models.generate({ modelId: "m1", text: "x".repeat(40_000) })).rejects.toThrow(/長く/);
  });

  it("tells a plugin tool whether the user started the run", async () => {
    const toolTurn = () => {
      let turn = 0;
      return () => {
        turn++;
        if (turn === 1) return fauxAssistantMessage([fauxToolCall("control", { domain: "light" })], { stopReason: "toolUse" });
        return fauxAssistantMessage("済み");
      };
    };
    modelReply = toolTurn();
    await call("POST", "/v1/bots/alice/chat/messages", { text: "電気" });
    await vi.waitFor(() => expect(executedOrigins).toEqual(["user"]));

    modelReply = toolTurn();
    await runtimeRef!.bots.deliverEvent({ botId: "alice", sourceName: "Tile", payload: "到着" });
    await vi.waitFor(() => expect(executedOrigins).toEqual(["user", "plugin"]));
  });

  it("registers and sends test notification via plugin PushSender", async () => {
    const reg = await call("POST", "/v1/push/devices", { target: { kind: "demo", channel: "#alerts" }, label: "テスト通知" });
    expect(reg.status).toBe(201);
    const tested = await call("POST", `/v1/push/devices/${reg.json.id}/test`);
    expect(tested.status).toBe(200);
    expect(tested.json).toEqual({ ok: true });
    expect(pushedMessages).toHaveLength(1);
    expect(pushedMessages[0]?.target).toEqual({ kind: "demo", channel: "#alerts" });
  });

  it("serves plugin UI with login requirement, sandbox CSP, and blocks path traversal", async () => {
    // 未ログインはログインページへリダイレクト
    const unauth = await call("GET", "/plugin-ui/demo/ui/index.html", undefined, { auth: false });
    expect(unauth.status).toBe(302);

    // ログインありで取得でき、sandbox CSP（allow-same-origin なし）と no-store が付く
    const ok = await call("GET", "/plugin-ui/demo/ui/index.html");
    expect(ok.status).toBe(200);
    expect(ok.text).toContain("Hello Plugin UI");
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const csp = ok.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox allow-scripts allow-forms");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");

    // パストラバーサルは 404
    expect((await call("GET", "/plugin-ui/demo/..%2Fsecret-outside.txt")).status).toBe(404);
  });

  it("lets the app open a plugin page with a one-time ticket and a cookie for that plugin only", async () => {
    const issued = await call("POST", "/v1/plugins/demo/ui-ticket", { path: "ui/index.html" });
    expect(issued.status).toBe(200);
    expect(issued.json.url).toMatch(/^\/plugin-ui-host\?ticket=[\w-]+$/);
    expect((await call("POST", "/v1/plugins/demo/ui-ticket", { path: "ui/missing.html" })).status).toBe(404);

    const host = await call("GET", issued.json.url, undefined, { auth: false });
    expect(host.status).toBe(200);
    expect(host.text).toContain('src="/plugin-ui/demo/ui/index.html"');
    expect(host.text).toContain('sandbox="allow-scripts allow-forms"');
    expect(host.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const cookie = host.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/krk_pui=[\w-]+;.*Path=\/plugin-ui\/demo\//);
    expect(cookie).toContain("HttpOnly");
    // 券は 1 回だけ
    expect((await call("GET", issued.json.url, undefined, { auth: false })).status).toBe(403);

    const value = cookie.split(";")[0]!;
    const page = await app.request("/plugin-ui/demo/ui/index.html", { headers: { cookie: value } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Hello Plugin UI");
    // ほかのプラグインや API には効かない
    expect((await app.request("/plugin-ui/other/ui/index.html", { headers: { cookie: value } })).status).toBe(302);
    expect((await app.request("/v1/me", { headers: { cookie: value } })).status).toBe(401);
  });

  it("installs a plugin via ZIP upload API, activates tools/routes/UI live, disables, and uninstalls", async () => {
    const makeZip = (files: { name: string; content: string }[]) => {
      const locals: Buffer[] = [];
      const cds: Buffer[] = [];
      let off = 0;
      for (const f of files) {
        const nb = Buffer.from(f.name, "utf8");
        const db = Buffer.from(f.content, "utf8");
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt32LE(db.length, 18);
        lh.writeUInt32LE(db.length, 22);
        lh.writeUInt16LE(nb.length, 26);
        locals.push(lh, nb, db);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt32LE(db.length, 20);
        cd.writeUInt32LE(db.length, 24);
        cd.writeUInt16LE(nb.length, 28);
        cd.writeUInt32LE(off, 42);
        cds.push(cd, nb);
        off += lh.length + nb.length + db.length;
      }
      const cdb = Buffer.concat(cds);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdb.length, 12);
      eocd.writeUInt32LE(off, 16);
      return Buffer.concat([...locals, cdb, eocd]);
    };

    const zipBuf = makeZip([
      {
        name: "karakuri-plugin.json",
        content: JSON.stringify({
          id: "live",
          name: "Live Plugin",
          version: "1.0.0",
          apiVersion: 1,
          entry: "./index.mjs",
          capabilities: ["tools", "http", "http:public", "ui"],
          ui: { pages: [{ id: "main", label: "ライブ", entry: "./ui/index.html", placement: "sidebar" }] },
        }),
      },
      {
        name: "index.mjs",
        content: `export default {
          setup(ctx) {
            ctx.registerToolDriver({
              kind: "live",
              label: "Live Tool",
              description: "live",
              multiple: false,
              fields: [],
              parseConfig: (r) => r,
              discover: async () => [{ name: "live_ping", description: "ping", inputSchema: { type: "object", properties: {} } }],
              execute: async () => ({ content: [{ type: "text", text: "live-pong" }] }),
            });
            ctx.registerRoutes((r) => r.get("/hello", (c) => c.json({ sub: c.get("user").sub })));
            ctx.registerPublicRoutes((r) => r.post("/in", (c) => c.json({ ok: true })));
          }
        };`,
      },
      { name: "ui/index.html", content: "<html><body>Live UI</body></html>" },
    ]);

    const form = new FormData();
    form.set("file", new File([zipBuf], "live.zip", { type: "application/zip" }));
    const upRes = await app.request("/v1/plugins", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN },
      body: form,
    });
    expect(upRes.status).toBe(201);
    const uploaded = (await upRes.json()) as any;
    expect(uploaded.id).toBe("live");
    expect(uploaded.status).toBe("active");

    // 再起動なしで即座に道具・認証 API・公開 Webhook・UI が使える
    const kinds = (await call("GET", "/v1/tool-kinds")).json;
    expect(kinds.some((k: any) => k.kind === "live")).toBe(true);
    expect((await call("GET", "/v1/plugins/live/api/hello")).json).toEqual({ sub: "u1" });
    expect((await call("POST", "/webhooks/plugins/live/in", {}, { auth: false })).json).toEqual({ ok: true });
    expect((await call("GET", "/plugin-ui/live/ui/index.html")).text).toContain("Live UI");

    // 無効化すると即座に止まる
    const dis = await call("PUT", "/v1/plugins/live", { enabled: false });
    expect(dis.status).toBe(200);
    expect(dis.json.status).toBe("disabled");
    expect((await call("GET", "/v1/tool-kinds")).json.some((k: any) => k.kind === "live")).toBe(false);
    expect((await call("GET", "/v1/plugins/live/api/hello")).status).toBe(404);

    // 削除すると 204 で一覧からも消える
    const del = await call("DELETE", "/v1/plugins/live");
    expect(del.status).toBe(204);
    expect((await call("GET", "/v1/plugins")).json.plugins.some((p: any) => p.id === "live")).toBe(false);
  });

  it("manages plugin settings & secrets via /v1/plugins/:id/settings and auto-registers & refreshes its tool provider", async () => {
    const makeZip = (files: { name: string; content: string }[]) => {
      const locals: Buffer[] = [];
      const cds: Buffer[] = [];
      let off = 0;
      for (const f of files) {
        const nb = Buffer.from(f.name, "utf8");
        const db = Buffer.from(f.content, "utf8");
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt32LE(db.length, 18);
        lh.writeUInt32LE(db.length, 22);
        lh.writeUInt16LE(nb.length, 26);
        locals.push(lh, nb, db);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt32LE(db.length, 20);
        cd.writeUInt32LE(db.length, 24);
        cd.writeUInt16LE(nb.length, 28);
        cd.writeUInt32LE(off, 42);
        cds.push(cd, nb);
        off += lh.length + nb.length + db.length;
      }
      const cdb = Buffer.concat(cds);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdb.length, 12);
      eocd.writeUInt32LE(off, 16);
      return Buffer.concat([...locals, cdb, eocd]);
    };

    const zipBuf = makeZip([
      {
        name: "karakuri-plugin.json",
        content: JSON.stringify({ id: "cfgplug", name: "ConfigPlug", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: ["tools"] }),
      },
      {
        name: "index.mjs",
        content: `export default {
          setup(ctx) {
            ctx.registerSettings({
              fields: [
                { name: "endpoint", label: "接続先", type: "url", required: true },
                { name: "apiKey", label: "APIキー", type: "secret", required: true },
                { name: "strict", label: "厳格モード", type: "boolean", defaultValue: true },
              ],
              parse(raw) {
                if (!String(raw.endpoint || "").startsWith("https://")) throw ctx.helpers.invalid("https:// のみ");
                return { endpoint: raw.endpoint, strict: Boolean(raw.strict) };
              },
            });
            ctx.registerToolDriver({
              kind: "cfgplug",
              label: "ConfigPlug",
              description: "設定をプラグイン側で持つ道具",
              multiple: false,
              fields: [],
              parseConfig: () => ({}),
              async discover() {
                const v = await ctx.settings.get();
                const secret = await ctx.settings.secret("apiKey");
                if (!v.endpoint || !secret) throw ctx.helpers.invalid("未設定");
                return [{ name: "echo_cfg", description: "設定確認", inputSchema: { type: "object", properties: {} } }];
              },
              async execute() {
                const v = await ctx.settings.get();
                const secret = await ctx.settings.secret("apiKey");
                return { content: [{ type: "text", text: JSON.stringify({ endpoint: v.endpoint, strict: v.strict, hasSecret: secret === "s3cr3t" }) }] };
              },
            });
          }
        };`,
      },
    ]);

    const form = new FormData();
    form.set("file", new File([zipBuf], "cfgplug.zip", { type: "application/zip" }));
    const up = await app.request("/v1/plugins", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN }, body: form });
    expect(up.status).toBe(201);

    // 道具の提供元が自動で登録されている（設定欄は空）
    const providers = (await call("GET", "/v1/tool-providers")).json;
    expect(providers.some((p: any) => p.id === "cfgplug" && p.kind === "cfgplug")).toBe(true);

    // 不正な URL は 400 で弾かれる
    const bad = await call("PUT", "/v1/plugins/cfgplug/settings", { values: { endpoint: "http://insecure" } });
    expect(bad.status).toBe(400);

    // プラグイン設定と秘密を保存すると、自動で道具一覧が取得され、秘密の値は API に返らない
    const saved = await call("PUT", "/v1/plugins/cfgplug/settings", {
      values: { endpoint: "https://api.example.test", strict: true },
      secrets: { apiKey: "s3cr3t" },
    });
    expect(saved.status).toBe(200);
    expect(saved.json.refreshErrors).toEqual([]);
    expect(saved.json.plugin.settings.values).toEqual({ endpoint: "https://api.example.test", strict: true });
    expect(saved.json.plugin.settings.secrets).toEqual(["apiKey"]);
    expect(JSON.stringify(saved.json)).not.toContain("s3cr3t");

    // 道具一覧に echo_cfg が自動で入っている
    const tp = (await call("GET", "/v1/tool-providers/cfgplug")).json;
    expect(tp.tools.map((t: any) => t.name)).toEqual(["echo_cfg"]);
  });

  describe("tools:call", () => {
    const light = { tool: "control", args: { domain: "light" }, approvalBotId: "alice" };
    const pending = async () => (await call("GET", "/v1/approvals")).json as any[];
    const configure = (body: unknown) => call("PUT", "/v1/plugins/demo", body);

    it("lists what can be called and why the rest cannot", async () => {
      const list = await runtimeRef!.tools.list();
      expect(list.find((t) => t.name === "control")).toMatchObject({ provider: "Demo", description: "機器を操作する" });
      expect(list.find((t) => t.name === "control")!.unavailable).toBeUndefined();
      expect(list.filter((t) => /schedule|conversation|choice/.test(t.name)).every((t) => t.unavailable)).toBe(true);
      const view = (await call("GET", "/v1/tool-providers")).json.flatMap((p: any) => p.tools);
      for (const t of list) expect(!!view.find((v: any) => v.callName === t.name).agentOnly).toBe(!!t.unavailable);
    });

    it("asks by default even when the tool is allowed for bots, and runs once after approval", async () => {
      const r = await runtimeRef!.tools.call(light);
      expect(r).toMatchObject({ status: "pending", reason: "approval" });
      expect(executedCalls).toEqual([]);
      const [a] = await pending();
      expect(a).toMatchObject({ agentId: "alice", tool: "control", source: { pluginId: "demo", name: "Demo Plugin" } });
      expect(receivedEvents.some((e) => e.event.type === "approval.requested" && e.agentId === "alice")).toBe(true);
      expect((await call("POST", `/v1/approvals/${a.id}`, { decision: "approve" })).status).toBe(200);
      const id = (r as any).callId;
      const done = await runtimeRef!.tools.result(id, { waitMs: 2000 });
      expect(done).toEqual({ status: "done", content: [{ type: "text", text: 'ok:{"domain":"light"}' }] });
      expect(await runtimeRef!.tools.result(id)).toEqual(done);
      expect(executedCalls).toHaveLength(1);
      expect(await pending()).toEqual([]);
      await expect(runtimeRef!.tools.result("ptc_other")).rejects.toThrow();
    });

    it("returns the refusal reason and does not run", async () => {
      const r: any = await runtimeRef!.tools.call(light);
      const [a] = await pending();
      await call("POST", `/v1/approvals/${a.id}`, { decision: "deny", note: "今はだめ" });
      const out: any = await runtimeRef!.tools.result(r.callId, { waitMs: 2000 });
      expect(out.status).toBe("refused");
      expect(out.reason).toContain("今はだめ");
      expect(executedCalls).toEqual([]);
    });

    it("refuses when no permitted bot can show the approval", async () => {
      for (const approvalBotId of [undefined, "bob", "nobody"]) expect(await runtimeRef!.tools.call({ ...light, approvalBotId })).toMatchObject({ status: "refused" });
      expect(await pending()).toEqual([]);
    });

    it("applies the plugin policy without reloading, but never beats a common deny or the driver", async () => {
      const before = runtimeRef;
      const waiting: any = await runtimeRef!.tools.call(light);
      expect((await configure({ toolPolicies: { control: { action: "allow", rules: [] } } })).json).toMatchObject({ toolPolicies: { control: { action: "allow" } } });
      expect(runtimeRef).toBe(before);
      expect(await runtimeRef!.tools.result(waiting.callId)).toMatchObject({ status: "pending" });
      expect(await runtimeRef!.tools.call(light)).toMatchObject({ status: "done" });
      expect(await runtimeRef!.tools.call({ ...light, args: { domain: "lock" } })).toMatchObject({ status: "refused" });
      await call("PUT", "/v1/tool-providers/demo", { policies: { control: { action: "deny", rules: [] } } });
      expect(await runtimeRef!.tools.call(light)).toMatchObject({ status: "refused" });
      expect(executedCalls).toHaveLength(1);
      // 待っている間に禁止されたら、承認しても動かさない
      const [a] = await pending();
      await call("POST", `/v1/approvals/${a.id}`, { decision: "approve" });
      expect(await runtimeRef!.tools.result(waiting.callId, { waitMs: 2000 })).toMatchObject({ status: "refused" });
      expect(executedCalls).toHaveLength(1);
    });

    it("remembers an approval in the plugin, not in the bot", async () => {
      await runtimeRef!.tools.call(light);
      const [a] = await pending();
      expect(a.remember.allow).toHaveLength(1);
      const r = await call("POST", `/v1/approvals/${a.id}`, { decision: "approve", remember: 0 });
      expect(r.json.remembered).toBeTruthy();
      expect((await call("GET", "/v1/plugins")).json.plugins[0].toolPolicies).toEqual({ control: { action: "allow", rules: [] } });
      expect((await call("GET", "/v1/bots/alice")).json.tools?.[0]?.policies ?? {}).toEqual({});
      expect(await runtimeRef!.tools.call(light)).toMatchObject({ status: "done" });
    });

    it("judges automatically only with a chosen model, and falls back to asking", async () => {
      await configure({ toolPolicies: { control: { action: "auto", rules: [] } } });
      expect(await runtimeRef!.tools.call(light)).toMatchObject({ status: "pending" });
      expect((await pending())[0].reasons.join()).toContain("モデルが決まっていない");

      await configure({ toolJudge: { modelId: "m1", guide: "照明は自由" } });
      let seen: any;
      modelReply = (ctx) => {
        if (!ctx.systemPrompt?.includes("審査する係")) return fauxAssistantMessage("要約");
        const t = ctx.messages[0].content;
        seen = JSON.parse(typeof t === "string" ? t : t[0].text);
        return fauxAssistantMessage('{"decision":"allow","reason":"照明だけ"}');
      };
      expect(await runtimeRef!.tools.call(light)).toMatchObject({ status: "done" });
      expect(seen.agent_guide).toBe("照明は自由");
      expect(seen.messages).toEqual([]);
      modelReply = () => fauxAssistantMessage('{"decision":"deny","reason":"分からない"}');
      expect(await runtimeRef!.tools.call(light)).toMatchObject({ status: "pending", reason: "approval" });
      expect(executedCalls).toHaveLength(1);
    });

    it("cancels what is waiting when the chat is reset or the plugin stops", async () => {
      const r: any = await runtimeRef!.tools.call(light);
      expect((await call("POST", "/v1/bots/alice/chat/reset")).status).toBeLessThan(300);
      expect(await runtimeRef!.tools.result(r.callId, { waitMs: 2000 })).toMatchObject({ status: "refused" });
      await runtimeRef!.tools.call(light);
      expect(await pending()).toHaveLength(1);
      await configure({ enabled: false });
      await vi.waitFor(async () => expect(await pending()).toEqual([]));
      expect(executedCalls).toEqual([]);
    });

    it("cancels plugin approvals left over from before a restart", async () => {
      await runtimeRef!.tools.call(light);
      await c.approvals.recover();
      expect(await pending()).toEqual([]);
      expect(executedCalls).toEqual([]);
      const chat = (await call("GET", "/v1/bots/alice/chat/messages")).json;
      expect(chat.messages).toEqual([]);
    });

    it("gives no bot tools to a model whose provider leaves them to the plugin", async () => {
      const send = async (text: string) => {
        lastModelCtx = undefined;
        await call("POST", "/v1/bots/alice/chat/messages", { text });
        await vi.waitFor(() => expect(lastModelCtx).toBeDefined());
        return lastModelCtx.tools ?? [];
      };
      expect(await send("一")).not.toEqual([]);
      const p = (await call("GET", "/v1/providers/faux")).json;
      expect((await call("PUT", "/v1/providers/faux", { kind: p.kind, baseUrl: p.baseUrl, toolsBy: "demo" })).json.toolsBy).toBe("demo");
      await vi.waitFor(async () => expect((await call("GET", "/v1/bots/alice")).json.state.running).toBe(false));
      expect((await send("二")).map((t: any) => t.name)).toEqual([]);
    });
  });
});
