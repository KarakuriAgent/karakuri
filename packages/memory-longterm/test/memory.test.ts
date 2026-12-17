import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventHub, consoleLogger, emptyUsage, systemClock, type AgentProfile, type ChatMessage, type MessageAuthor, type Session, type Stores, type ToolProviderRuntime } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { chunk, longTermMemory, outsider, runText, type LongTermMemory } from "../src/index.js";

// 文字の 2-gram を数えるだけの、決まった結果を返す埋め込みと並べ直し
const DIM = 512;
const grams = (t: string) => {
  const s = t.replace(/\s+/g, "");
  return Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));
};
const vec = (t: string) => {
  const v = new Array<number>(DIM).fill(0);
  for (const g of grams(t)) {
    let h = 0;
    for (const ch of g) h = (h * 31 + ch.codePointAt(0)!) % DIM;
    v[h]! += 1;
  }
  return v;
};
const overlap = (q: string, d: string) => {
  const qs = new Set(grams(q));
  return grams(d).filter((g) => qs.has(g)).length;
};

let server: Server;
let base: string;
let embedded: string[];
let reranked: { query: string; documents: string[] }[];
/** 埋め込みの API が止まっている */
let down: boolean;

beforeEach(async () => {
  down = false;
  embedded = [];
  reranked = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const b = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      if (down) res.writeHead(503).end("{}");
      else if (req.url === "/v1/embeddings") {
        embedded.push(...b.input);
        res.end(JSON.stringify({ data: b.input.map((t: string, index: number) => ({ index, embedding: vec(t) })) }));
      } else if (req.url === "/v1/rerank") {
        reranked.push({ query: b.query, documents: b.documents });
        res.end(JSON.stringify({ results: b.documents.map((d: string, index: number) => ({ index, relevance_score: overlap(b.query, d) })) }));
      } else res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

let mem: LongTermMemory | undefined;
afterEach(async () => {
  await mem?.stop();
  mem = undefined;
  server.closeAllConnections();
  server.close();
});

const T0 = Date.parse("2026-11-03T12:00:00Z");
let n = 0;
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

function msg(sessionId: string, runId: string, role: ChatMessage["role"], text: string, min: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: `m${++n}`, sessionId, role, parts: [{ type: "text", text }], meta: { runId }, createdAt: at(min), receivedAt: at(min), ...extra };
}

async function setup(o: { origins?: Record<string, MessageAuthor> } = {}) {
  const stores: Stores = createMemoryStores();
  await stores.settings.update({ timezone: "Asia/Tokyo" });
  for (const [id, name, kind] of [["alice", "秘書", "bot"], ["bob", "開発", "bot"], ["chat", "チャット", "chat"]] as const) {
    await stores.agents.upsert({ id, name, kind } as unknown as AgentProfile);
  }
  const session = async (id: string, agentId: string, kind: Session["kind"], extra: Partial<Session> = {}) =>
    stores.sessions.upsert({ id, agentId, kind, createdAt: at(0), updatedAt: at(0), ...extra });
  await session("s-alice", "alice", "bot");
  await session("s-bob", "bob", "bot");
  await session("s-chat", "chat", "chat", { title: "調べもの" });
  const hub = new EventHub();
  const m = longTermMemory({
    stores,
    dbPath: ":memory:",
    logger: consoleLogger("error"),
    clock: systemClock,
    origin: async (id) => o.origins?.[id],
    subscribe: (signal) => hub.subscribe(signal),
  });
  mem = m;
  m.start();
  const runtime = (config: Record<string, unknown>): ToolProviderRuntime => ({ id: "memory", name: "長期記憶", config: m.driver.parseConfig(config), secret: async () => undefined, setInternalSecret: async () => true });
  const p = runtime({ baseUrl: base, embedModel: "ruri-v3-310m", rerankModel: "ruri-v3-reranker-310m" });
  const ctx = (agentId: string, sessionId: string) => ({ runId: "now", sessionId, callId: "c", agentId, settings: {}, agentSecret: async () => undefined });
  const call = async (tool: string, args: object, c = ctx("bob", "s-bob"), prov = p) => {
    const r = await m.driver.execute(prov, tool, args, c);
    return (r.content[0] as { text: string }).text;
  };
  return { stores, hub, m, p, runtime, ctx, call };
}

describe("runText と chunk", () => {
  it("keeps user and bot text and tool names, but drops tool results and thinking", () => {
    const msgs: ChatMessage[] = [
      msg("s", "r1", "user", "家計簿のDBをSQLiteにしたい", 0),
      { ...msg("s", "r1", "assistant", "", 1), parts: [{ type: "thinking", text: "考え中" }, { type: "toolCall", callId: "c1", name: "web_search", args: {} }] },
      { ...msg("s", "r1", "tool", "", 2), parts: [{ type: "toolResult", callId: "c1", name: "web_search", content: [{ type: "text", text: "検索結果の本文" }], isError: false }] },
      msg("s", "r1", "assistant", "SQLiteにしましょう", 3),
    ];
    const r = runText(msgs, "秘書")!;
    expect(r.lines).toEqual(["ユーザー: 家計簿のDBをSQLiteにしたい", "（秘書が道具 web_search を使った）", "秘書: SQLiteにしましょう"]);
    expect(r.lines.join()).not.toContain("考え中");
    expect(r.lines.join()).not.toContain("検索結果の本文");
  });

  it("splits on line boundaries and cuts lines that are too long", () => {
    expect(chunk(["あ".repeat(5), "い".repeat(5)], 8)).toEqual(["あああああ", "いいいいい"]);
    expect(chunk(["う".repeat(20)], 8)).toEqual(["うううううううう", "うううううううう", "うううう"]);
    expect(chunk(["a", "b", "c"], 8)).toEqual(["a\nb\nc"]);
  });
});

describe("長期記憶", () => {
  it("indexes past bot conversations on discover, and finds and reads them", async () => {
    const { stores, m, p, call } = await setup();
    await stores.messages.append([
      msg("s-alice", "r1", "user", "家計簿アプリのDBはMySQLじゃなくてSQLiteにすることにした", 0),
      msg("s-alice", "r1", "assistant", "了解です。SQLiteで進めます", 1),
      msg("s-alice", "r2", "user", "明日の10時に歯医者の予約がある", 60),
      msg("s-alice", "r2", "assistant", "覚えておきます", 61),
    ]);
    expect((await m.driver.discover(p, AbortSignal.timeout(5000))).map((t) => t.name)).toEqual(["recall", "read_memory"]);
    await m.idle();
    // 文書には前置き、質問にも前置きが付く
    expect(embedded.some((t) => t.startsWith("検索文書: 2026-11-03T21:00+09:00（火） Bot「秘書」の会話\nユーザー: 家計簿"))).toBe(true);

    const found = await call("recall", { query: "家計簿のDBは何にした" });
    expect(embedded.at(-1)).toBe("検索クエリ: 家計簿のDBは何にした");
    expect(reranked.at(-1)!.query).toBe("家計簿のDBは何にした");
    expect(found).toMatch(/<memory-\w+>/);
    expect(found.indexOf("[r1]")).toBeGreaterThan(-1);
    expect(found.indexOf("[r1]")).toBeLessThan(found.indexOf("[r2]"));

    const full = await call("read_memory", { id: "r1" });
    expect(full).toContain("ユーザー: 家計簿アプリのDBはMySQLじゃなくてSQLiteにすることにした");
    expect(full).toContain("秘書: 了解です。SQLiteで進めます");
    await expect(call("read_memory", { id: "nope" })).rejects.toThrow("という記録はありません");
  });

  it("indexes a run when it ends", async () => {
    const { stores, hub, m, p, call } = await setup();
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    expect(await call("recall", { query: "引っ越し" })).toBe("探せる過去の会話がまだありません");
    await stores.messages.append([msg("s-alice", "r9", "user", "引っ越し業者はアートに決めた", 0), msg("s-alice", "r9", "assistant", "了解", 1)]);
    hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r9", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    expect(await call("recall", { query: "引っ越し業者はどこ" })).toContain("[r9]");
  });

  it("only reads from topic chats unless chats are set to be remembered", async () => {
    const { stores, hub, m, p, runtime, call, ctx } = await setup();
    await stores.messages.append([
      msg("s-alice", "r1", "user", "パクチーが苦手", 0),
      msg("s-chat", "c1", "user", "パクチーの栄養を調べて", 10),
      msg("s-chat", "c1", "assistant", "パクチーにはビタミンが多いです", 11),
    ]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    // チャットからも探せる。チャットの会話は入っていない
    const fromChat = await call("recall", { query: "パクチー" }, ctx("chat", "s-chat2"));
    expect(fromChat).toContain("[r1]");
    expect(fromChat).not.toContain("[c1]");
    expect(embedded.join()).not.toContain("栄養");
    // 終わった実行も入れない
    await stores.messages.append([msg("s-chat", "c2", "user", "パクチーの育て方", 20)]);
    hub.publish({ sessionId: "s-chat", agentId: "chat", event: { type: "run.completed", runId: "c2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    expect(embedded.join()).not.toContain("育て方");

    // オンにすると入る。オフに戻すと消える
    const on = runtime({ baseUrl: base, embedModel: "ruri-v3-310m", indexChats: true });
    await m.driver.discover(on, AbortSignal.timeout(5000));
    await m.idle();
    expect(await call("recall", { query: "パクチーの栄養" }, undefined, on)).toContain("[c1]");
    const off = runtime({ baseUrl: base, embedModel: "ruri-v3-310m" });
    await m.driver.discover(off, AbortSignal.timeout(5000));
    await m.idle();
    expect(await call("recall", { query: "パクチーの栄養" }, undefined, off)).not.toContain("[c1]");
  });

  it("skips runs the model can still see in the current conversation", async () => {
    const { stores, m, p, call, ctx } = await setup();
    await stores.messages.append([
      msg("s-alice", "old", "user", "カメラはX-T5を使っている", 0),
      msg("s-alice", "new", "user", "カメラのレンズを買いたい", 60),
    ]);
    const start = (await stores.messages.listBySession("s-alice")).find((x) => x.meta.runId === "new")!;
    await stores.sessions.patch("s-alice", { context: { startMessageId: start.id, trimmedAt: at(61) } });
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    const r = await call("recall", { query: "カメラ" }, ctx("alice", "s-alice"));
    expect(r).toContain("[old]");
    expect(r).not.toContain("[new]");
    // ほかの会話からは両方見える
    expect(await call("recall", { query: "カメラ" })).toContain("[new]");
  });

  it("filters by scope and date", async () => {
    const { stores, m, p, call, ctx } = await setup();
    await stores.messages.append([
      msg("s-alice", "a1", "user", "旅行は京都にする", 0),
      msg("s-bob", "b1", "user", "旅行の写真を整理した", 60 * 24 * 10),
    ]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    // 今の会話に見えているものは外れるので、別の会話から呼ぶ
    const self = await call("recall", { query: "旅行", scope: "self" }, ctx("bob", "s-other"));
    expect(self).toContain("[b1]");
    expect(self).not.toContain("[a1]");
    const early = await call("recall", { query: "旅行", until: "2026-11-05" });
    expect(early).toContain("[a1]");
    expect(early).not.toContain("[b1]");
    await expect(call("recall", { query: "旅行", since: "11/5" })).rejects.toThrow("YYYY-MM-DD");
  });

  it("refuses runs that started from an external chat", async () => {
    const channel: MessageAuthor = { type: "channel", pluginId: "line", channelId: "c", senderId: "x", name: "LINE" };
    const { stores, m, p, call, ctx } = await setup({ origins: { bob: channel } });
    await stores.messages.append([msg("s-alice", "r1", "user", "妹の誕生日は3月8日", 0)]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    await expect(call("recall", { query: "誕生日" })).rejects.toThrow("外部チャット");
    await expect(call("read_memory", { id: "r1" })).rejects.toThrow("外部チャット");
    expect(await call("recall", { query: "誕生日" }, ctx("alice", "s-alice2"))).toContain("[r1]");
  });

  it("treats chats, plugin events and outside notices as outsiders, but not the user's schedules", () => {
    const ev = (x: object): MessageAuthor => ({ type: "event", name: "e", ...x });
    expect(outsider(undefined)).toBe(false);
    expect(outsider({ type: "user" })).toBe(false);
    expect(outsider({ type: "agent", agentId: "a", name: "A", reply: false })).toBe(false);
    expect(outsider({ type: "channel", pluginId: "p", channelId: "c", senderId: "s", name: "n" })).toBe(true);
    expect(outsider(ev({ scheduleId: "sch" }))).toBe(false);
    expect(outsider(ev({ scheduleId: "sch", instructionBy: "bot" }))).toBe(false);
    expect(outsider(ev({ scheduleId: "sch", instructionBy: "plugin" }))).toBe(true);
    expect(outsider(ev({ pluginId: "hook" }))).toBe(true);
    expect(outsider(ev({ providerId: "mcp", subscriptionId: "sub" }))).toBe(true);
    expect(outsider(ev({ providerId: "mcp", taskId: "t" }))).toBe(true);
  });

  it("starts even when the API is down, and catches up later", async () => {
    const { stores, hub, m, p, call } = await setup();
    await stores.messages.append([msg("s-alice", "r1", "user", "車検は来年の5月", 0)]);
    down = true;
    await expect(m.driver.discover(p, AbortSignal.timeout(5000))).rejects.toThrow();
    await m.idle();
    // 止まっている間に終わった実行
    await stores.messages.append([msg("s-bob", "r2", "user", "車のタイヤを替えた", 1)]);
    hub.publish({ sessionId: "s-bob", agentId: "bob", event: { type: "run.completed", runId: "r2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    down = false;
    await stores.messages.append([msg("s-alice", "r3", "user", "車の保険を見直した", 2)]);
    hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r3", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    const out = await call("recall", { query: "車", limit: 10 }, { runId: "now", sessionId: "s-none", callId: "c", agentId: "chat", settings: {}, agentSecret: async () => undefined });
    for (const id of ["r1", "r2", "r3"]) expect(out).toContain(`[${id}]`);
  });

  it("drops only the missing run when reading it", async () => {
    const { stores, m, p, call } = await setup();
    await stores.messages.append([msg("s-alice", "r1", "user", "ジムは火曜と金曜", 0), msg("s-alice", "r2", "user", "ジムの会費が上がった", 1)]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    const all = await stores.messages.listBySession("s-alice");
    await stores.messages.deleteBySession("s-alice");
    await stores.messages.append(all.filter((x) => x.meta.runId === "r2"));
    await expect(call("read_memory", { id: "r1" })).rejects.toThrow("削除");
    await expect(call("read_memory", { id: "r1" })).rejects.toThrow("ありません");
    expect(await call("read_memory", { id: "r2" })).toContain("会費");
  });

  it("forgets reset and deleted conversations", async () => {
    const { stores, hub, m, p, call } = await setup();
    await stores.messages.append([msg("s-alice", "r1", "user", "ふるさと納税でホタテを頼んだ", 0), msg("s-bob", "r2", "user", "ふるさと納税の上限を計算した", 1)]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    await stores.messages.deleteBySession("s-alice");
    hub.publish({ agentId: "alice", event: { type: "chat.reset", sessionId: "s-alice" } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    await stores.sessions.delete("s-bob");
    hub.publish({ agentId: "bob", event: { type: "session.deleted", sessionId: "s-bob" } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    // 索引から消えている（残っていれば「削除されています」になる）
    await expect(call("read_memory", { id: "r2" })).rejects.toThrow("ありません");
    expect(await call("recall", { query: "ふるさと納税" }, { ...(await setupCtx()) })).toBe("探せる過去の会話がまだありません");
  });

  it("rebuilds the index when the embedding model changes", async () => {
    const { stores, m, runtime } = await setup();
    await stores.messages.append([msg("s-alice", "r1", "user", "TOEICは3月に受ける", 0)]);
    await m.driver.discover(runtime({ baseUrl: base, embedModel: "ruri-v3-310m" }), AbortSignal.timeout(5000));
    await m.idle();
    const first = embedded.filter((t) => t.includes("TOEIC")).length;
    await m.driver.discover(runtime({ baseUrl: base, embedModel: "ruri-v3-310m", rerankModel: "x" }), AbortSignal.timeout(5000)).catch(() => undefined);
    await m.idle();
    // 並べ直しのモデルだけなら作り直さない
    expect(embedded.filter((t) => t.includes("TOEIC")).length).toBe(first);
    await m.driver.discover(runtime({ baseUrl: base, embedModel: "other-model" }), AbortSignal.timeout(5000));
    await m.idle();
    expect(embedded.filter((t) => t.includes("TOEIC")).length).toBe(first + 1);
  });
});

async function setupCtx() {
  return { runId: "now", sessionId: "s-none", callId: "c", agentId: "chat", settings: {}, agentSecret: async () => undefined };
}
