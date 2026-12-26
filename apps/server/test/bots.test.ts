import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxText, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { MAX_CHAIN_MESSAGES, type Stores } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "../src/app.js";
import { createContainer } from "../src/container.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";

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

function setup(stores: Stores) {
  const authSessions = new MemoryAuthSessionStore();
  const c = createContainer(cfg, { stores, authSessions, logger: silent });
  const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
  const login = authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
  const request = async (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { cookie: `${SESSION_COOKIE}=${(await login).token}`, origin: ORIGIN, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await request(method, path, body);
    const t = await res.text();
    return { status: res.status, json: (t ? JSON.parse(t) : undefined) as any };
  };
  const raw = async (method: string, path: string, data: Buffer) =>
    app.request(path, { method, headers: { cookie: `${SESSION_COOKIE}=${(await login).token}`, origin: ORIGIN, "content-type": "image/png" }, body: new Uint8Array(data) });
  return { c, call, request, raw };
}

const textOf = (m: any): string =>
  typeof m.content === "string" ? m.content : m.content.map((p: any) => p.text ?? "").join("");

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("bots (%s)", (_name, makeStores) => {
  let faux: FauxProviderRegistration;
  let t: ReturnType<typeof setup>;

  beforeEach(async () => {
    faux = registerFauxProvider({ api: "faux-bots", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    t = setup(makeStores());
    await t.call("POST", "/v1/providers", { id: "faux", kind: "faux-bots", baseUrl: "http://faux.invalid" });
    await t.call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 8000, maxTokens: 1000 });
    for (const id of ["chat", "alice", "bob"]) {
      expect((await t.call("POST", "/v1/agents", { id, name: id.toUpperCase(), modelId: "faux/faux-1", description: `${id} の役割` })).status).toBe(201);
    }
  });
  afterEach(() => faux.unregister());

  const history = async (bot: string) => (await t.call("GET", `/v1/bots/${bot}/chat/messages`)).json.messages as any[];
  const summary = async (bot: string) =>
    (await history(bot)).map((m) => `${m.role}:${m.author?.type === "agent" ? `${m.author.agentId}:` : ""}${m.parts.map((p: any) => p.text ?? p.type).join("|")}`);
  const idle = (...bots: string[]) =>
    vi.waitFor(async () => {
      expect(await t.c.stores.inbox.listOpen()).toEqual([]);
      for (const b of bots) expect((await t.call("GET", `/v1/bots/${b}/chat`)).json.activeRunId).toBeNull();
    });
  const gate = () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { open, wait };
  };
  const sendTo = (target: string, message: string, extra = {}) => fauxToolCall("message_agent", { target, message, ...extra });

  it("keeps exactly one chat agent; everything else is a bot", async () => {
    expect((await t.call("GET", "/v1/agents")).json.map((a: any) => [a.id, a.kind])).toEqual([["alice", "bot"], ["bob", "bot"], ["chat", "chat"]]);
    expect((await t.call("GET", "/v1/bots")).json.map((a: any) => a.id)).toEqual(["alice", "bob"]);
    expect((await t.call("GET", "/v1/settings")).json.defaultAgentId).toBe("chat");
    expect((await t.call("PUT", "/v1/settings", { defaultAgentId: "alice" })).status).toBe(400);
    expect((await t.call("DELETE", "/v1/agents/chat")).status).toBe(409);
    expect((await t.call("PUT", "/v1/bots/chat", { name: "x", modelId: "faux/faux-1" })).status).toBe(409);
    expect((await t.call("GET", "/v1/bots/chat/chat")).status).toBe(404);
    // 説明を知らないクライアントが更新しても消えない
    expect((await t.call("PUT", "/v1/agents/alice", { name: "A", modelId: "faux/faux-1" })).json).toMatchObject({ kind: "bot", description: "alice の役割" });

    expect((await t.call("POST", "/v1/sessions", { agentId: "alice" })).status).toBe(400);
    const s = (await t.call("POST", "/v1/sessions", {})).json;
    expect(s.agentId).toBe("chat");
    expect((await t.call("PATCH", `/v1/sessions/${s.id}`, { agentId: "bob" })).status).toBe(400);
  });

  it("asks with choice buttons, ends the turn, and marks what the user said", async () => {
    await t.c.tools.registerSystem();
    const tools = [{ providerId: "choices", include: ["ask_choice"] }];
    for (const id of ["alice", "bob"]) expect((await t.call("PUT", `/v1/agents/${id}`, { name: id, modelId: "faux/faux-1", tools })).status).toBe(200);
    const ask = (question: string, options: unknown = ["赤", "青"]) => fauxAssistantMessage([fauxText("ふむ"), fauxToolCall("ask_choice", { question, options })], { stopReason: "toolUse" });
    const card = async (n: number) => (await history("alice")).filter((m) => m.meta.card)[n]?.meta.card;
    const asking = async () => (await t.call("GET", "/v1/bots")).json.find((b: any) => b.id === "alice").state.asking;
    const events: string[] = [];
    const ac = new AbortController();
    void (async () => {
      for await (const e of t.c.hub.subscribe(ac.signal)) if (e.event.type === "message.updated") events.push((e.event.message.meta.card as any).blocks[1].answer ?? "-");
    })();

    // 出したら番を終える。モデルは続けて呼ばれない
    faux.setResponses([ask("どっち？"), fauxAssistantMessage("赤ですね"), ask("次は？"), fauxAssistantMessage("緑ですね")]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "選んで" });
    await idle("alice");
    expect(faux.state.callCount).toBe(1);
    expect(await card(0)).toEqual({ waiting: true, blocks: [{ type: "text", text: "どっち？" }, { type: "choices", options: ["赤", "青"] }] });
    expect((await history("alice")).map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect((await history("alice"))[2].parts[0].card).toBeUndefined();
    expect(await asking()).toBe(true);

    // 押すと、本人の発言になる
    const id = (await history("alice"))[1].id;
    expect((await t.call("POST", `/v1/messages/${id}/card`, { say: "黒" })).status).toBe(409);
    expect((await t.call("POST", `/v1/messages/${id}/card`, { say: "赤" })).status).toBe(200);
    await idle("alice");
    expect((await card(0)).blocks[1]).toEqual({ type: "choices", options: ["赤", "青"], answer: "赤", closed: true });
    expect((await t.call("POST", `/v1/messages/${id}/card`, { say: "青" })).status).toBe(409);
    expect((await summary("alice")).slice(3)).toEqual(["user:赤", "assistant:赤ですね"]);
    expect(await asking()).toBeUndefined();

    // 自由に書いて答えてもよい
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "次" });
    await idle("alice");
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "緑" });
    await idle("alice");
    expect((await card(1)).blocks[1]).toEqual({ type: "choices", options: ["赤", "青"], closed: true });
    expect(await asking()).toBeUndefined();
    expect(events).toEqual(["-", "赤", "-", "-"]);
    ac.abort();

    // 選択肢が足りない・ボタンを見る人がいないときは断り、モデルに続けさせる
    const refused: string[] = [];
    faux.setResponses(
      Array.from({ length: 12 }, () => (ctx: any) => {
        const last = ctx.messages.at(-1);
        const text = textOf(last);
        if (last.role === "toolResult") return text.includes("送信しました") ? fauxAssistantMessage("頼みました") : (refused.push(text), fauxAssistantMessage("文章で聞きます"));
        if (text.includes("Bob に頼んで")) return fauxAssistantMessage([sendTo("bob", "調べて", { expects_reply: false })], { stopReason: "toolUse" });
        return ask("x", text.includes("1 つだけ") ? ["赤", "赤"] : undefined);
      }),
    );
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "1 つだけ" });
    await idle("alice");
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "Bob に頼んで" });
    await idle("alice", "bob");
    expect((await t.call("PUT", "/v1/agents/chat", { name: "chat", modelId: "faux/faux-1", tools })).status).toBe(200);
    const s = (await t.call("POST", "/v1/sessions", {})).json;
    await t.request("POST", `/v1/sessions/${s.id}/messages`, { text: "選んで" }).then((r) => r.text());
    expect(refused).toEqual([expect.stringContaining("options"), expect.stringContaining("ほかの Bot からの依頼"), expect.stringContaining("この会話では")]);
    expect((await t.call("GET", "/v1/bots")).json.every((b: any) => !b.state.asking)).toBe(true);
  });

  it("reacts to what the user said, and can end the turn with only a reaction", async () => {
    await t.c.tools.registerSystem();
    const tools = [{ providerId: "reaction", include: ["react"] }];
    for (const id of ["alice", "bob"]) expect((await t.call("PUT", `/v1/agents/${id}`, { name: id, modelId: "faux/faux-1", tools })).status).toBe(200);
    const react = (args: object) => fauxAssistantMessage([fauxToolCall("react", args)], { stopReason: "toolUse" });
    const say = async (text: string) => {
      await t.call("POST", "/v1/bots/alice/chat/messages", { text });
      await idle("alice", "bob");
    };
    const reactions = async () => (await history("alice")).filter((m) => m.role === "user").map((m) => m.meta.reactions);
    const results = async () => (await history("alice")).filter((m) => m.role === "tool").map((m) => m.parts[0].content[0].text);

    // リアクションだけで終える。モデルは続けて呼ばれない
    faux.setResponses([react({ emoji: "👍", finish: true }), fauxAssistantMessage("呼ばれない")]);
    await say("ありがとう");
    expect(faux.state.callCount).toBe(1);
    expect(await reactions()).toEqual([["👍"]]);
    expect((await history("alice")).map((m) => m.role)).toEqual(["user", "assistant", "tool"]);

    // 前の発言にも付けられ、返信も続けられる。モデルに渡す発言は変わらない
    let seen = "";
    faux.setResponses([react({ emoji: "❤", quote: "ありが" }), react({ emoji: "🎉" }), (ctx: any) => ((seen = JSON.stringify(ctx.messages.filter((m: any) => m.role === "user"))), fauxAssistantMessage("おめでとう"))]);
    await say("受かった");
    expect(await reactions()).toEqual([["👍", "❤️"], ["🎉"]]);
    expect(seen).not.toContain("🎉");

    // 外す。付いていないもの・絵文字でないもの・見つからない発言は断る
    faux.setResponses([react({ emoji: "👍", quote: "ありが", remove: true }), react({ emoji: "👍", quote: "ありが", remove: true }), react({ emoji: "いいね" }), react({ emoji: "👍", quote: "ない文" }), fauxAssistantMessage("外しました")]);
    await say("外して");
    expect(await reactions()).toEqual([["❤️"], ["🎉"], undefined]);
    expect((await results()).slice(-4)).toEqual([expect.stringContaining("外しました"), expect.stringContaining("付いていません"), expect.stringContaining("絵文字を 1 つ"), expect.stringContaining("見つかりません")]);

    // ほかの Bot からの依頼では使えない
    expect((await t.call("PUT", "/v1/agents/alice", { name: "alice", modelId: "faux/faux-1", tools: [] })).status).toBe(200);
    let refused = "";
    faux.setResponses(
      Array.from({ length: 5 }, () => (ctx: any) => {
        const last = ctx.messages.at(-1);
        if (last.role === "toolResult") return textOf(last).includes("リアクション") ? ((refused = textOf(last)), fauxAssistantMessage("文章で")) : fauxAssistantMessage("頼みました");
        return textOf(last).includes('kind="notice"') ? react({ emoji: "👍", finish: true }) : fauxAssistantMessage([sendTo("bob", "調べて", { expects_reply: false })], { stopReason: "toolUse" });
      }),
    );
    await say("Bob に頼んで");
    expect(refused).toContain("ほかの Bot からの依頼");
  });

  it("continues one chat per bot, separate from sessions", async () => {
    faux.setResponses([
      fauxAssistantMessage("1"),
      (ctx) => {
        expect(ctx.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
        return fauxAssistantMessage("2");
      },
    ]);
    const [a, b] = await Promise.all([t.call("GET", "/v1/bots/alice/chat"), t.call("GET", "/v1/bots/alice/chat")]);
    expect(a.json.id).toBe(b.json.id);
    const r = await t.call("POST", "/v1/bots/alice/chat/messages", { text: "a" });
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ status: "started", runId: expect.any(String) });
    await idle("alice");
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "b" });
    await idle("alice");
    expect(await summary("alice")).toEqual(["user:a", "assistant:1", "user:b", "assistant:2"]);

    expect((await t.call("GET", "/v1/sessions")).json).toEqual([]);
    expect((await t.call("GET", `/v1/sessions/${a.json.id}`)).status).toBe(404);

    const p1 = (await t.call("GET", "/v1/bots/alice/chat/messages?limit=3")).json;
    expect([p1.messages.length, p1.hasMore]).toEqual([3, true]);
    const p2 = (await t.call("GET", `/v1/bots/alice/chat/messages?limit=3&before=${p1.messages[0].id}`)).json;
    expect([p2.messages.length, p2.hasMore]).toEqual([1, false]);
    expect((await t.call("GET", "/v1/bots/alice/chat/messages?before=nope")).status).toBe(400);
    expect((await t.call("GET", "/v1/bots/alice/chat/messages?limit=0")).status).toBe(400);
  });

  it("delivers a request to another bot and wakes the sender with the reply", async () => {
    faux.setResponses([
      (ctx) => {
        expect(ctx.systemPrompt).toContain("bob の役割");
        expect(ctx.tools?.map((x) => x.name)).toEqual(["message_agent"]);
        return fauxAssistantMessage([sendTo("bob", "調べて")], { stopReason: "toolUse" });
      },
      // 以降は alice の続きと bob の実行が並行するので、内容で判定する
      ...Array.from({ length: 3 }, () => (ctx: any) => {
        const last = textOf(ctx.messages.at(-1));
        if (last.includes('id="alice" name="ALICE" kind="request"')) return fauxAssistantMessage("調査結果");
        if (last.includes('id="bob" name="BOB" kind="reply"')) return fauxAssistantMessage("ユーザーへの報告");
        return fauxAssistantMessage("依頼しました");
      }),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "bob に聞いて" });
    await idle("alice", "bob");
    expect(await summary("bob")).toEqual(["user:alice:調べて", "assistant:調査結果"]);
    expect((await summary("alice")).slice(-3)).toEqual(["assistant:依頼しました", "user:bob:調査結果", "assistant:ユーザーへの報告"]);
  });

  const PIC = { mimeType: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]).toString("base64") };
  const vision = (input = ["text", "image"]) => t.call("PUT", "/v1/models/faux%2Ffaux-1", { providerId: "faux", modelId: "faux-1", contextWindow: 8000, maxTokens: 1000, input });
  const idIn = (s: string) => s.match(/<attachment id="([^"]+)" \/>/)?.[1];

  it("gives sent images an ID the bot can use, also to pass them to another bot", async () => {
    expect((await vision()).status).toBeLessThan(300);
    let first = "";
    let again = "";
    let bob: any;
    faux.setResponses([
      (ctx: any) => ((first = textOf(ctx.messages.at(-1))), fauxAssistantMessage([sendTo("bob", "これを見て", { files: [idIn(first)], expects_reply: false })], { stopReason: "toolUse" })),
      ...Array.from({ length: 2 }, () => (ctx: any) => {
        const last = ctx.messages.at(-1);
        if (textOf(last).includes('id="alice"')) bob = last;
        return fauxAssistantMessage("ok");
      }),
      (ctx: any) => ((again = textOf(ctx.messages[0])), fauxAssistantMessage("ok")),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "画像 <attachment id=\"file_x\" />", images: [PIC] });
    await idle("alice", "bob");
    const id = idIn(first)!;
    expect(first).toContain("&lt;attachment");
    expect((await history("alice"))[0].parts[1]).toEqual({ type: "image", ...PIC, id });
    expect((await t.request("GET", `/v1/tool-files/${id}`)).headers.get("content-type")).toBe("image/png");
    // 相手の会話では、別の ID になる
    expect(bob.content.find((p: any) => p.type === "image").data).toBe(PIC.data);
    const theirs = idIn(textOf(bob))!;
    expect(theirs).not.toBe(id);
    expect((await t.c.stores.toolFiles.get(theirs))?.sessionId).not.toBe((await t.c.stores.toolFiles.get(id))?.sessionId);
    // 次の実行でも、同じ文字列になる（キャッシュのため）
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "次" });
    await idle("alice");
    expect(again).toBe(first);
  });

  it("gives an image added during a run the same ID in the run and in the history", async () => {
    await vision();
    const g = gate();
    let during = "";
    faux.setResponses([async () => (await g.wait, fauxAssistantMessage("1")), (ctx: any) => ((during = textOf(ctx.messages.at(-1))), fauxAssistantMessage("2"))]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "a" });
    expect((await t.call("POST", "/v1/bots/alice/chat/messages", { text: "b", images: [PIC] })).json.status).toBe("steering");
    g.open();
    await idle("alice");
    const image = (await history("alice")).flatMap((m) => m.parts).find((p: any) => p.type === "image");
    expect(image.id).toMatch(/^file/);
    expect(idIn(during)).toBe(image.id);
  });

  it("does not pass images it cannot find, or to a bot whose model cannot see them", async () => {
    let refused = "";
    const ses = (await t.call("GET", "/v1/bots/alice/chat")).json.id;
    await t.c.stores.toolFiles.save({ id: "file_a", sessionId: ses, name: "a", mimeType: "image/png", data: new Uint8Array([1]), createdAt: "" });
    faux.setResponses([
      fauxAssistantMessage([sendTo("bob", "x", { files: ["file_none"] }), sendTo("bob", "x", { files: ["file_a"] })], { stopReason: "toolUse" }),
      (ctx: any) => ((refused = ctx.messages.slice(-2).map(textOf).join("\n")), fauxAssistantMessage("ok")),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "go" });
    await idle("alice", "bob");
    expect(refused).toContain("'file_none' が見つかりません");
    expect(refused).toContain("画像を読めない");
    expect(await history("bob")).toEqual([]);
  });

  it("reports a failed request back to the sender", async () => {
    faux.setResponses([
      fauxAssistantMessage([sendTo("bob", "x")], { stopReason: "toolUse" }),
      ...Array.from({ length: 3 }, () => (ctx: any) =>
        textOf(ctx.messages.at(-1)).includes('id="alice"')
          ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" })
          : fauxAssistantMessage("ok"),
      ),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "go" });
    await idle("alice", "bob");
    expect(await summary("alice")).toContain("user:bob:依頼を処理できませんでした: boom");
  });

  const put = (id: string, b: object = {}) => t.call("PUT", `/v1/bots/${id}`, { name: id.toUpperCase(), modelId: "faux/faux-1", ...b });
  const state = async (id: string) => (await t.call("GET", `/v1/bots/${id}`)).json.state;

  it("limits messaging to the same group", async () => {
    expect((await t.call("GET", "/v1/groups")).json).toMatchObject([{ id: "main", name: "メイン" }]);
    expect((await t.call("GET", "/v1/bots/bob")).json.groupId).toBe("main");
    const dev = (await t.call("POST", "/v1/groups", { name: "開発" })).json;
    expect((await put("bob", { groupId: "nope" })).status).toBe(404);
    expect((await put("bob", { groupId: dev.id })).json.groupId).toBe(dev.id);
    expect((await put("bob")).json).toMatchObject({ groupId: dev.id, description: "bob の役割" }); // 省略したら今のまま

    // 相手がいなければツールも一覧も出さない
    await t.call("POST", "/v1/bots", { id: "carol", name: "CAROL", modelId: "faux/faux-1" });
    let ctx1: any;
    faux.setResponses([
      (ctx: any) => ((ctx1 = ctx), fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "x" })], { stopReason: "toolUse" })),
      (ctx: any) => fauxAssistantMessage(textOf(ctx.messages.at(-1))),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "bob に" });
    await idle("alice", "bob");
    expect(ctx1.systemPrompt).toContain("carol");
    expect(ctx1.systemPrompt).not.toContain("bob");
    expect((await summary("alice")).at(-1)).toContain("'bob' という宛先はありません");
    expect(await history("bob")).toEqual([]);

    expect((await t.call("DELETE", `/v1/groups/${dev.id}`)).status).toBe(409); // Bot が残っている
    expect((await t.call("DELETE", "/v1/groups/main")).status).toBe(409);
    expect((await t.call("PATCH", `/v1/groups/${dev.id}`, { name: "開発部", order: -1 })).json.name).toBe("開発部");
    expect((await t.call("GET", "/v1/groups")).json.map((g: any) => g.name)).toEqual(["開発部", "メイン"]);
    await put("bob", { groupId: "main" });
    expect((await t.call("DELETE", `/v1/groups/${dev.id}`)).status).toBe(204);
  });

  it("keeps one lead per group and clears it when the bot moves or is deleted", async () => {
    const dev = (await t.call("POST", "/v1/groups", { name: "開発" })).json;
    const patch = (id: string, b: object) => t.call("PATCH", `/v1/groups/${id}`, b);
    const lead = async () => (await t.call("GET", "/v1/groups")).json.find((g: any) => g.id === dev.id).leadBotId;
    expect((await patch(dev.id, { leadBotId: "bob" })).status).toBe(400); // まだメイングループにいる
    expect((await patch("main", { leadBotId: "bob" })).status).toBe(400);
    expect((await patch(dev.id, { leadBotId: "nope" })).status).toBe(404);
    await put("bob", { groupId: dev.id });
    expect((await patch(dev.id, { leadBotId: "bob" })).json.leadBotId).toBe("bob");
    await patch(dev.id, { name: "開発部" }); // 省略したら今のまま
    await put("bob");
    expect(await lead()).toBe("bob");
    await patch(dev.id, { leadBotId: null });
    expect(await lead()).toBeUndefined();

    await patch(dev.id, { leadBotId: "bob" });
    await put("bob", { groupId: "main" });
    expect(await lead()).toBeUndefined();
    await put("bob", { groupId: dev.id });
    await patch(dev.id, { leadBotId: "bob" });
    expect((await t.call("DELETE", "/v1/bots/bob")).status).toBe(204);
    expect(await lead()).toBeUndefined();
  });

  it("uses the current group even when it changes during a run, but still delivers promised replies", async () => {
    const dev = (await t.call("POST", "/v1/groups", { name: "開発" })).json;
    const g = gate();
    faux.setResponses(
      Array.from({ length: 6 }, () => async (ctx: any) => {
        const last = textOf(ctx.messages.at(-1));
        if (last.includes('kind="request"')) return await g.wait, fauxAssistantMessage("調べた結果");
        if (last.includes('from="user"')) return fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "調べて" })], { stopReason: "toolUse" });
        return fauxAssistantMessage("了解");
      }),
    );
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "頼む" });
    await vi.waitFor(async () => expect((await state("bob")).running).toBe(true));
    await put("bob", { groupId: dev.id });
    g.open();
    await idle("alice", "bob");
    expect(await summary("alice")).toContain("user:bob:調べた結果");
  });

  it("keeps, replaces and removes avatars", async () => {
    const avatar = { image: "data:image/png;base64,aGk=", color: "#a05a32" };
    expect((await put("bob", { avatar })).json.avatar).toEqual(avatar);
    expect((await put("bob")).json.avatar).toEqual(avatar); // 省略したら今のまま
    expect((await put("bob", { avatar: { ...avatar, image: "https://example.com/a.png" } })).status).toBe(400);
    expect((await put("bob", { avatar: { ...avatar, image: "data:image/svg+xml;base64,aGk=" } })).status).toBe(400);
    expect((await put("bob", { avatar: null })).json.avatar).toBeUndefined();
  });

  it("sets the avatar from an image file", async () => {
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("data")]);
    const send = async (data: Buffer, query = "") => {
      const res = await t.raw("PUT", `/v1/agents/bob/avatar${query}`, data);
      return { status: res.status, json: (await res.json()) as any };
    };
    const image = `data:image/png;base64,${png.toString("base64")}`;
    expect((await send(png)).json).toMatchObject({ id: "bob", groupId: "main", description: "bob の役割", avatar: { image } });
    expect((await send(png, "?color=%23a05a32")).json.avatar).toEqual({ image, color: "#a05a32" });
    const got = await t.request("GET", "/v1/agents/bob/avatar");
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await got.arrayBuffer()).equals(png)).toBe(true);

    expect((await send(Buffer.from("<svg/>"))).status).toBe(400);
    expect((await send(png, "?color=red")).status).toBe(400);
    expect((await send(Buffer.concat([png, Buffer.alloc(600_000)]))).status).toBe(400);
    expect((await t.call("PUT", "/v1/agents/chat/avatar", { image })).json.avatar).toEqual({ image });
    expect((await t.call("PUT", "/v1/agents/nope/avatar", { image })).status).toBe(404);
    expect((await t.call("DELETE", "/v1/agents/bob/avatar")).status).toBe(204);
    expect((await t.call("GET", "/v1/agents/bob/avatar")).status).toBe(404);
  });

  it("keeps the main bot inside the main group", async () => {
    const dev = (await t.call("POST", "/v1/groups", { name: "開発" })).json;
    const main = (mainBotId: string | null) => t.call("PUT", "/v1/settings", { mainBotId });
    expect((await main("chat")).status).toBe(404);
    await put("bob", { groupId: dev.id });
    expect((await main("bob")).status).toBe(400);
    expect((await main("alice")).json.mainBotId).toBe("alice");
    expect((await put("alice", { groupId: dev.id })).status).toBe(409);
    expect((await t.call("PUT", "/v1/settings", { timezone: "UTC" })).json.mainBotId).toBe("alice");
    expect((await main(null)).json.mainBotId).toBeUndefined();
    await main("alice");
    await t.call("DELETE", "/v1/bots/alice");
    expect((await t.call("GET", "/v1/settings")).json.mainBotId).toBeUndefined();
  });

  it("marks finished replies and failures as unread until read", async () => {
    const boom = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "調べて" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("依頼した"),
      fauxAssistantMessage("結果"),
      fauxAssistantMessage("まとめ"),
      fauxAssistantMessage("まとめ"),
    ]);
    expect(await state("alice")).toEqual({ unread: false, running: false, waiting: 0 });
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "頼む" });
    await idle("alice", "bob");
    await vi.waitFor(async () => expect(await state("alice")).toEqual({ unread: true, running: false, waiting: 0 }));
    expect((await state("bob")).unread).toBe(false); // Bot からの依頼に答えただけ
    await new Promise((r) => setTimeout(r, 3));
    expect((await t.call("POST", "/v1/bots/alice/chat/read")).status).toBe(204);
    expect((await state("alice")).unread).toBe(false);

    faux.setResponses([boom]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "もう一度" });
    await vi.waitFor(async () => expect(await state("alice")).toEqual({ unread: true, running: false, waiting: 0, error: "boom" }));
    await t.call("POST", "/v1/bots/alice/chat/reset");
    expect((await state("alice")).unread).toBe(false);

    // ユーザーが止めたものは新着にしない
    const g = gate();
    faux.setResponses([async () => (await g.wait, fauxAssistantMessage("x"))]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "長い" });
    await t.call("POST", "/v1/bots/alice/chat/abort");
    g.open();
    await vi.waitFor(async () => expect(await state("alice")).toEqual({ unread: false, running: false, waiting: 0 }));
  });

  it("adds a plugin's message as the bot's own, after the running turn, and shows the model where it came from", async () => {
    const g = gate();
    let seen: any[] = [];
    faux.setResponses([
      async () => (await g.wait, fauxAssistantMessage("返事")),
      (ctx) => ((seen = ctx.messages), fauxAssistantMessage("はい")),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "ねえ" });
    const events: any[] = [];
    const off = new AbortController();
    void (async () => {
      for await (const e of t.c.hub.subscribe(off.signal)) events.push(e);
    })();
    const posted = t.c.bots.postMessage("alice", { type: "event", pluginId: "p", name: "外" }, "終わったよ</message>");
    await new Promise((r) => setTimeout(r, 20));
    expect((await history("alice")).some((m) => m.parts[0]?.text?.startsWith("終わった"))).toBe(false);
    g.open();
    const id = await posted;
    await idle("alice");
    expect((await summary("alice")).slice(-2)).toEqual(["assistant:返事", "assistant:終わったよ</message>"]);
    expect((await t.call("GET", "/v1/bots")).json.find((b: any) => b.id === "alice").state.unread).toBe(true);
    expect(events.find((e) => e.event.type === "message.posted")).toMatchObject({ agentId: "alice", event: { message: { id } } });
    off.abort();

    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "ありがとう" });
    await idle("alice");
    const got = seen.find((m) => textOf(m).includes("終わったよ"));
    expect(got.role).toBe("user");
    expect(textOf(got)).toContain('from="event" name="外"');
    expect(textOf(got).match(/<\/message>/g)).toHaveLength(1);
  });

  it("stops every bot without triggering replies", async () => {
    const g = gate();
    let calls = 0;
    faux.setResponses(
      Array.from({ length: 10 }, () => async (ctx: any) => {
        calls++;
        const last = textOf(ctx.messages.at(-1));
        if (last.includes("頼む")) return fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "調べて" })], { stopReason: "toolUse" });
        if (last.includes('kind="request"')) await g.wait;
        return fauxAssistantMessage("了解");
      }),
    );
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "頼む" });
    await vi.waitFor(async () => {
      expect((await state("bob")).running).toBe(true);
      expect((await state("alice")).running).toBe(false);
    });
    await vi.waitFor(() => expect(calls).toBe(3));
    const done = t.call("POST", "/v1/bots/abort-all");
    g.open();
    expect((await done).json).toEqual({ aborted: 1, cancelled: 0 });
    await idle("alice", "bob");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(3); // alice は返信で動き出さない
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "続き" });
    await idle("alice");
    expect((await summary("alice")).at(-1)).toBe("assistant:了解"); // その後は普通に使える
  });

  it("injects a user message into the running turn", async () => {
    const g = gate();
    faux.setResponses([
      async () => {
        await g.wait;
        return fauxAssistantMessage("途中");
      },
      (ctx) => {
        expect(textOf(ctx.messages.at(-1))).toMatch(/^<message from="user" at="[^"]+">\n追加\n<\/message>$/);
        return fauxAssistantMessage("反映");
      },
    ]);
    const first = await t.call("POST", "/v1/bots/alice/chat/messages", { text: "開始" });
    const second = await t.call("POST", "/v1/bots/alice/chat/messages", { text: "追加" });
    expect(second.json).toMatchObject({ status: "steering", runId: first.json.runId });
    expect((await t.call("GET", "/v1/bots/alice/chat")).json.pending.map((i: any) => i.text)).toEqual(["追加"]);
    g.open();
    await idle("alice");
    expect(await summary("alice")).toEqual(["user:開始", "assistant:途中", "user:追加", "assistant:反映"]);
  });

  it("does not lose a message that missed the running turn", async () => {
    const g = gate();
    faux.setResponses([
      async () => {
        await g.wait;
        return fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" });
      },
      fauxAssistantMessage("次の実行"),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "1" });
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "2" });
    g.open();
    await idle("alice");
    expect((await summary("alice")).slice(-2)).toEqual(["user:2", "assistant:次の実行"]);
  });

  it("stops endless bot-to-bot exchanges and duplicate sends", async () => {
    let n = 0;
    faux.setResponses(
      Array.from({ length: 200 }, () => (ctx: any) => {
        const last = ctx.messages.at(-1);
        if (last.role === "toolResult") return fauxAssistantMessage("終わり");
        const me = ctx.systemPrompt.includes("(id: alice) です") ? "bob" : "alice";
        return fauxAssistantMessage([sendTo(me, `ping ${n++}`, { expects_reply: false })], { stopReason: "toolUse" });
      }),
    );
    const { json } = await t.call("POST", "/v1/bots/alice/chat/messages", { text: "始めて" });
    await idle("alice", "bob");
    const chain = await t.c.stores.inbox.listByChain(json.inboxId);
    expect(chain.filter((i) => i.author.type === "agent")).toHaveLength(MAX_CHAIN_MESSAGES);

    faux.setResponses([
      fauxAssistantMessage([sendTo("bob", "同じ", { expects_reply: false }), sendTo("bob", "同じ", { expects_reply: false })], { stopReason: "toolUse" }),
      fauxAssistantMessage("ok"),
      fauxAssistantMessage("ok"),
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "二重" });
    await idle("alice", "bob");
    expect((await summary("bob")).filter((m) => m === "user:alice:同じ")).toHaveLength(1);
  });

  it("offers no messaging when it is turned off", async () => {
    await t.call("PUT", "/v1/bots/bob", { name: "BOB", modelId: "faux/faux-1", messaging: false });
    faux.setResponses([
      (ctx) => {
        expect(ctx.tools ?? []).toEqual([]);
        return fauxAssistantMessage([fauxText("ok")]);
      },
    ]);
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "x" });
    await idle("alice");
    expect(await summary("alice")).toEqual(["user:x", "assistant:ok"]);
  });

  it("resets and deletes while running", async () => {
    const g = gate();
    const hang = async () => {
      await g.wait;
      return fauxAssistantMessage("遅い");
    };
    faux.setResponses([hang, hang]);
    const chat = (await t.call("GET", "/v1/bots/alice/chat")).json;
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "1" });
    const reset = t.call("POST", "/v1/bots/alice/chat/reset");
    setTimeout(g.open, 10);
    expect((await reset).status).toBe(204);
    expect(await history("alice")).toEqual([]);
    expect((await t.call("GET", "/v1/bots/alice/chat")).json.id).toBe(chat.id);

    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "2" });
    expect((await t.call("DELETE", "/v1/bots/alice")).status).toBe(204);
    expect((await t.call("GET", "/v1/bots/alice")).status).toBe(404);
    expect(await t.c.stores.sessions.get(chat.id)).toBeNull();
    expect(await t.c.stores.messages.listBySession(chat.id)).toEqual([]);
    expect(await t.c.stores.inbox.listOpen()).toEqual([]);
  });

  it("recovers the inbox after a restart without re-running interrupted work", async () => {
    const base = { agentId: "bob", text: "x", expectsReply: true, author: { type: "agent", agentId: "alice", name: "ALICE", reply: false }, createdAt: "2026-01-01T00:00:00Z" } as const;
    await t.c.stores.inbox.save([
      { ...base, id: "i1", chainId: "i1", text: "中断された", status: "running" },
      { ...base, id: "i2", chainId: "i2", text: "待っていた", status: "queued", expectsReply: false },
    ]);
    faux.setResponses([fauxAssistantMessage("ok"), fauxAssistantMessage("ok")]);
    await t.c.bots.start();
    await idle("alice", "bob");
    expect(await summary("bob")).toEqual(["user:alice:待っていた", "assistant:ok"]);
    expect((await summary("alice"))[0]).toContain("サーバーの再起動で中断");
  });

  it("returns start failures to the caller and stays usable", async () => {
    const bob = (await t.c.stores.agents.get("bob"))!;
    await t.c.stores.agents.upsert({ ...bob, modelId: "missing" });
    expect((await t.call("POST", "/v1/bots/bob/chat/messages", { text: "x" })).status).toBe(404);
    await t.c.stores.agents.upsert(bob);
    faux.setResponses([fauxAssistantMessage("ok")]);
    expect((await t.call("POST", "/v1/bots/bob/chat/messages", { text: "y" })).json.status).toBe("started");
    await idle("bob");
  });

  it("streams events of every chat", async () => {
    faux.setResponses([fauxAssistantMessage("ok")]);
    const reader = (await t.request("GET", "/v1/events")).body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const until = async (s: string) => {
      while (!buf.includes(s)) buf += dec.decode((await reader.read()).value, { stream: true });
    };
    await until("event: ready");
    await t.call("POST", "/v1/bots/alice/chat/messages", { text: "x" });
    await until("event: run.completed");
    expect(buf).toContain("event: inbox.updated");
    const data = [...buf.matchAll(/^data: (.+)$/gm)].map((m) => JSON.parse(m[1]!)).find((e) => e.event?.type === "run.completed");
    expect(data.agentId).toBe("alice");
    await reader.cancel();
  });
});

describe("sqlite migration", () => {
  it("splits existing agents into one chat agent and bots, keeping history", () => {
    const dir = mkdtempSync(join(tmpdir(), "karakuri-"));
    try {
      const path = join(dir, "v1.db");
      const old = new DatabaseSync(path);
      old.exec(`
        CREATE TABLE providers (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
        CREATE TABLE models (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
        CREATE TABLE agents (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, updated_at TEXT NOT NULL, doc TEXT NOT NULL);
        CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, doc TEXT NOT NULL);
        CREATE TABLE settings (key TEXT PRIMARY KEY, doc TEXT NOT NULL);
        INSERT INTO agents VALUES ('a', '{"id":"a"}'), ('b', '{"id":"b"}');
        INSERT INTO settings VALUES ('global', '{"defaultAgentId":"b","seededProviders":["omlx"]}');
        INSERT INTO sessions VALUES ('s1', 'a', 't', '{"id":"s1","agentId":"a"}'), ('s2', 'b', 't', '{"id":"s2","agentId":"b"}');
        INSERT INTO messages(id, session_id, doc) VALUES ('m1', 's1', '{}');
        PRAGMA user_version = 1;`);
      old.close();
      const db = openDatabase(path);
      const docs = (table: string) => (db.prepare(`SELECT doc FROM ${table} ORDER BY 1`).all() as { doc: string }[]).map((r) => JSON.parse(r.doc));
      expect(docs("agents")).toEqual([{ id: "a", kind: "bot", groupId: "main" }, { id: "b", kind: "chat" }]);
      expect(docs("sessions")).toEqual([{ id: "s1", agentId: "b", kind: "chat" }, { id: "s2", agentId: "b", kind: "chat" }]);
      expect(docs("settings")).toEqual([{ seededProviders: ["omlx"] }]);
      expect(docs("messages")).toHaveLength(1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
