import { describe, expect, it } from "vitest";
import { ConversationSearch, snippetOf, type ChatMessage, type Session, type Stores, type ToolDriver } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { conversationTools } from "@karakuri/tools-basic";

const at = "2026-12-21T00:00:00.000Z";
const session = (id: string, kind: Session["kind"], extra: Partial<Session> = {}): Session => ({ id, kind, agentId: kind === "bot" ? "robo" : "chat-agent", createdAt: at, updatedAt: at, ...extra });
let n = 0;
const msg = (sessionId: string, role: ChatMessage["role"], text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${++n}`,
  sessionId,
  role,
  parts: role === "tool" ? [{ type: "toolResult", callId: "c", name: "t", content: [{ type: "text", text }], isError: false }] : [{ type: "text", text }],
  meta: {},
  createdAt: at,
  ...extra,
});

async function seed(stores: Stores) {
  n = 0;
  await stores.agents.upsert({ id: "robo", kind: "bot", name: "ロボ" } as never);
  await stores.sessions.upsert(session("c1", "chat", { title: "旅行の相談" }));
  await stores.sessions.upsert(session("c2", "chat", { title: "秘密", nsfw: true }));
  await stores.sessions.upsert(session("b1", "bot"));
  await stores.messages.append([
    msg("c1", "user", "京都の宿を探して"), // m1
    msg("c1", "assistant", "Kyoto Hotel が空いています"), // m2
    msg("c1", "tool", "京都の検索結果"), // m3
    msg("c2", "user", "京都のこと"), // m4
    msg("b1", "user", "予約番号は AB-123 です"), // m5
    msg("b1", "assistant", "覚えました"), // m6
  ]);
}

for (const [name, make] of [
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
  ["memory", () => createMemoryStores()],
] as const) {
  describe(`会話の検索（${name}）`, () => {
    it("本文の言葉で、範囲の会話を新しい順に探す", async () => {
      const stores = make();
      await seed(stores);
      const ids = (r: ChatMessage[]) => r.map((m) => m.id);
      const all = ["c1", "c2", "b1"];
      expect(ids(await stores.messages.search({ terms: ["京都"], sessionIds: all, limit: 10 }))).toEqual(["m4", "m1"]); // 道具の結果は入れない
      expect(ids(await stores.messages.search({ terms: ["京都"], sessionIds: ["c1"], limit: 10 }))).toEqual(["m1"]);
      expect(ids(await stores.messages.search({ terms: ["kyoto hotel"], sessionIds: all, limit: 10 }))).toEqual(["m2"]); // 大文字と小文字は区別しない
      expect(ids(await stores.messages.search({ terms: ["ab-123", "予約"], sessionIds: all, limit: 10 }))).toEqual(["m5"]); // すべての語を含む
      expect(ids(await stores.messages.search({ terms: ["京都", "予約"], sessionIds: all, limit: 10 }))).toEqual([]);
    });

    it("更新と削除に索引が追いつく", async () => {
      const stores = make();
      await seed(stores);
      await stores.messages.append([{ ...msg("c1", "assistant", "大阪にしました"), id: "m2" }]);
      expect((await stores.messages.search({ terms: ["Hotel"], sessionIds: ["c1"], limit: 10 })).length).toBe(0);
      expect((await stores.messages.search({ terms: ["大阪"], sessionIds: ["c1"], limit: 10 })).map((m) => m.id)).toEqual(["m2"]);
      await stores.messages.deleteBySession("c1");
      expect((await stores.messages.search({ terms: ["大阪"], sessionIds: ["c1"], limit: 10 })).length).toBe(0);
    });

    it("見つけた発言から最新まで、前後を読む", async () => {
      const stores = make();
      await stores.sessions.upsert(session("b1", "bot"));
      await stores.messages.append(Array.from({ length: 100 }, (_, i) => ({ ...msg("b1", "user", `発言 ${i}`), id: `x${i}` })));
      const page = await stores.messages.pageThrough("b1", { through: "x20", limit: 50, context: 10 });
      expect(page?.messages[0]?.id).toBe("x10");
      expect(page?.messages.at(-1)?.id).toBe("x99");
      expect(page?.hasMore).toBe(true);
      // 最新の limit 件より少なくはしない
      const recent = await stores.messages.pageThrough("b1", { through: "x95", limit: 50, context: 10 });
      expect(recent?.messages[0]?.id).toBe("x50");
      expect(await stores.messages.pageThrough("b1", { through: "nope", limit: 50, context: 10 })).toBeNull();
      expect((await stores.messages.around("b1", "x50", { before: 2, after: 1 }))?.map((m) => m.id)).toEqual(["x48", "x49", "x50", "x51"]);
    });

    it("種類と NSFW で範囲を決め、見出しと抜粋を付ける", async () => {
      const stores = make();
      await seed(stores);
      const search = new ConversationSearch({ stores });
      const chats = await search.search("京都", { kinds: ["chat"], nsfw: false }, 10);
      expect(chats.map((h) => [h.messageId, h.title])).toEqual([["m1", "旅行の相談"]]);
      expect((await search.search("京都", { kinds: ["chat"], nsfw: true }, 10)).map((h) => h.messageId)).toEqual(["m4", "m1"]);
      const bots = await search.search("予約番号", { kinds: ["bot"], nsfw: false }, 10);
      expect(bots).toMatchObject([{ messageId: "m5", kind: "bot", title: "ロボ", agentId: "robo", snippet: "予約番号は AB-123 です" }]);
      await expect(search.around("c2", "m4", { kinds: ["chat"], nsfw: false }, { before: 1, after: 1 })).rejects.toThrow();
    });
  });
}

describe("道具「会話の検索」", () => {
  const runtime = (range?: string) => ({ id: "conversations", name: "会話の検索", config: range ? { range } : {}, secret: async () => undefined, setInternalSecret: async () => true });
  const ctx = { runId: "r", sessionId: "s", callId: "c", agentId: "robo" } as Parameters<ToolDriver["execute"]>[3];

  it("設定の範囲だけを探し、前後を読める", async () => {
    const stores = createMemoryStores();
    await seed(stores);
    const driver = conversationTools({ search: new ConversationSearch({ stores }), origin: async () => ({ type: "user" }), timezone: async () => "Asia/Tokyo" });
    const text = async (range: string | undefined, tool: string, args: unknown) => ((await driver.execute(runtime(range), tool, args, ctx)).content[0] as { text: string }).text;

    expect(driver.parseConfig({})).toEqual({ range: "chat" });
    expect(() => driver.parseConfig({ range: "all" })).toThrow();
    expect(await text(undefined, "search_conversations", { query: "予約番号" })).toContain("見つかりませんでした");
    expect(await text("bot", "search_conversations", { query: "予約番号" })).toContain("session: b1 / message: m5");
    const both = await text("both", "search_conversations", { query: "京都" });
    expect(both).toContain("message: m1");
    expect(both).not.toContain("message: m4"); // NSFW のチャットは出さない
    const read = await text("chat", "read_conversation", { session: "c1", message: "m1", after: 5 });
    expect(read).toContain("▶ [");
    expect(read).toContain("Kyoto Hotel");
    expect(read).not.toContain("京都の検索結果"); // 道具の結果は読ませない
    await expect(text("chat", "read_conversation", { session: "b1", message: "m5" })).rejects.toThrow();
  });

  it("本人以外が始めた実行では断る", async () => {
    const stores = createMemoryStores();
    await seed(stores);
    const driver = conversationTools({ search: new ConversationSearch({ stores }), origin: async () => ({ type: "channel", pluginId: "p", channelId: "c", senderId: "s", name: "x" }) });
    await expect(driver.execute(runtime("both"), "search_conversations", { query: "京都" }, ctx)).rejects.toThrow(/外部チャット/);
  });
});

describe("snippetOf", () => {
  it("見つけた語のまわりを切り出す", () => {
    const long = `${"あ".repeat(200)}目印${"い".repeat(200)}`;
    const s = snippetOf(long, ["目印"], 60);
    expect(s).toContain("目印");
    expect(s.startsWith("…")).toBe(true);
    expect(s.endsWith("…")).toBe(true);
  });
});

describe("GET /v1/search", () => {
  it("チャットと Bot の会話を探し、NSFW は求められたときだけ含める", async () => {
    const { createContainer } = await import("../src/container.js");
    const { createApp } = await import("../src/app.js");
    const { MemoryAuthSessionStore } = await import("../src/auth/sessions.js");
    const { SESSION_COOKIE } = await import("../src/auth/oidc.js");
    const ORIGIN = "http://karakuri.test";
    const silent = { debug() {}, info() {}, warn() {}, error() {} };
    const stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    const c = createContainer(
      {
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
      },
      { stores, authSessions, logger: silent },
    );
    await seed(stores);
    const app = createApp({ ...c, logger: silent, version: "test" });
    const login = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    const get = async (path: string) => (await app.request(path, { headers: { cookie: `${SESSION_COOKIE}=${login.token}`, origin: ORIGIN } })).json() as Promise<any>;
    expect((await get("/v1/search?q=%E4%BA%AC%E9%83%BD")).hits.map((h: any) => h.messageId)).toEqual(["m1"]);
    expect((await get("/v1/search?q=%E4%BA%AC%E9%83%BD&nsfw=1")).hits.map((h: any) => h.messageId)).toEqual(["m4", "m1"]);
    expect((await get("/v1/search?q=AB-123")).hits).toMatchObject([{ messageId: "m5", kind: "bot", agentId: "robo" }]);
  });
});
