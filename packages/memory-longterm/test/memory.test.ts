import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventHub, consoleLogger, emptyUsage, systemClock, type AgentProfile, type CallModel, type ChatMessage, type MessageAuthor, type ModelConfig, type Session, type Stores, type ToolProviderRuntime } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { chunk, longTermMemory, MemoryIndex, outsider, runText, textDiff, type LongTermMemory, type LongTermMemoryDeps } from "../src/index.js";
import { normalize } from "../src/ingest.js";

// 文字の 2-gram を数えるだけの、決まった結果を返す埋め込みと並べ直し
const DIM = 512;
const grams = (t: string) => {
  const s = t.replace(/\s+/g, "");
  return Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));
};
/** 前置きと、日時で始まる見出しの行は見ない（中身の近さだけを測る） */
const content = (t: string) => t.replace(/^検索(?:クエリ|文書): /, "").replace(/^\d{4}-\d{2}-\d{2}T[^\n]*\n/, "");
const vec = (t: string) => {
  const v = new Array<number>(DIM).fill(0);
  for (const g of grams(content(t))) {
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

async function setup(o: { origins?: Record<string, MessageAuthor>; callModel?: CallModel; tuning?: LongTermMemoryDeps["tuning"] } = {}) {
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
  await stores.models.upsert({ id: "cloud" } as unknown as ModelConfig);
  const hub = new EventHub();
  const m = longTermMemory({
    stores,
    dbPath: ":memory:",
    logger: consoleLogger("error"),
    clock: systemClock,
    origin: async (id) => o.origins?.[id],
    subscribe: (signal) => hub.subscribe(signal),
    ...(o.callModel ? { callModel: o.callModel } : {}),
    ...(o.tuning ? { tuning: o.tuning } : {}),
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
    expect((await m.driver.discover(p, AbortSignal.timeout(5000))).map((t) => t.name)).toEqual(["recall", "read_memory", "remember", "forget"]);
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

describe("取り込み", () => {
  /** メッセージの中身に応じて決まった答えを返すモデル */
  function fakeModel(answer: (input: { messages: { n: number; from: string; text: string }[]; known_facts: { id: string; text: string }[] }) => object) {
    const calls: { modelId: string; text: string }[] = [];
    const call: CallModel = async (c) => {
      calls.push({ modelId: c.modelId, text: c.text });
      return { text: "```json\n" + JSON.stringify(answer(JSON.parse(c.text))) + "\n```", truncated: false };
    };
    return { call, calls };
  }
  const ep = (summary: string) => ({ summary, decisions: [], open_items: [], entities: [{ name: "大阪", kind: "place", aliases: ["おおさか"] }] });
  const answer = (input: { messages: { n: number; from: string; text: string }[]; known_facts: { id: string; text: string }[] }) => {
    const user = input.messages.find((m) => m.from === "ユーザー")!;
    if (user.text.includes("東京")) return { episode: ep("住まいの話"), facts: [{ op: "add", scope: "user", kind: "profile", text: "ユーザーは東京に住んでいる", message: user.n, quote: "東京に住んでいる", confidence: 0.9 }] };
    if (user.text.includes("大阪")) {
      const old = input.known_facts.find((f) => f.text.includes("東京"));
      return { episode: ep("引っ越しの話"), facts: [{ op: old ? "supersede" : "add", target: old?.id, scope: "user", kind: "profile", text: "ユーザーは大阪に住んでいる", message: user.n, quote: "大阪に引っ越した", confidence: 0.9, entities: ["大阪"] }] };
    }
    return { episode: ep("雑談"), facts: [] };
  };
  const other = { runId: "now", sessionId: "s-none", callId: "c", agentId: "chat", settings: {}, agentSecret: async () => undefined };

  it("makes episodes and facts after each run, and replaces old facts", async () => {
    const model = fakeModel(answer);
    const { stores, hub, m, runtime, call } = await setup({ callModel: model.call });
    const p = runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" });
    await stores.messages.append([msg("s-alice", "r1", "user", "私は東京に住んでいるよ", 0), msg("s-alice", "r1", "assistant", "覚えておきます", 1)]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.modelId).toBe("cloud");
    expect(await call("recall", { query: "どこに住んでいる" }, other, p)).toContain("ユーザーは東京に住んでいる（2026-11-03 から）");

    await stores.messages.append([msg("s-bob", "r2", "user", "先週大阪に引っ越したんだ", 60 * 24)]);
    hub.publish({ sessionId: "s-bob", agentId: "bob", event: { type: "run.completed", runId: "r2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    expect(model.calls).toHaveLength(2);
    // 前の事実が、似た事実として渡っている
    expect(model.calls[1]!.text).toContain("ユーザーは東京に住んでいる");
    const out = await call("recall", { query: "どこに住んでいる" }, other, p);
    expect(out).toContain("ユーザーは大阪に住んでいる");
    expect(out).not.toContain("ユーザーは東京に住んでいる");
    expect(out).toContain("要約：引っ越しの話");

    // 置き換えた会話を消すと、前の事実に戻る
    await stores.messages.deleteBySession("s-bob");
    await stores.sessions.delete("s-bob");
    hub.publish({ agentId: "bob", event: { type: "session.deleted", sessionId: "s-bob" } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    const back = await call("recall", { query: "どこに住んでいる" }, other, p);
    expect(back).toContain("ユーザーは東京に住んでいる");
    expect(back).not.toContain("大阪");
  });

  it("does not ingest topic chats, and keeps facts when the embedding model changes", async () => {
    const model = fakeModel(answer);
    const { stores, m, runtime, call } = await setup({ callModel: model.call });
    await stores.messages.append([msg("s-chat", "c1", "user", "大阪のおすすめを調べて", 0), msg("s-alice", "r1", "user", "私は東京に住んでいるよ", 1)]);
    await m.driver.discover(runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" }), AbortSignal.timeout(5000));
    await m.idle();
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.text).not.toContain("おすすめ");
    const p2 = runtime({ baseUrl: base, embedModel: "other-model", ingestModel: "cloud" });
    await m.driver.discover(p2, AbortSignal.timeout(5000));
    await m.idle();
    // 取り込み直さない
    expect(model.calls).toHaveLength(1);
    expect(await call("recall", { query: "東京に住んでいる" }, other, p2)).toContain("ユーザーは東京に住んでいる");
  });

  it("skips a run when the model's answer cannot be used, and retries after a failure", async () => {
    let mode: "bad" | "down" | "ok" = "bad";
    const call: CallModel = async (c) => {
      if (mode === "down") throw new Error("接続できません");
      if (mode === "bad") return { text: "すみません", truncated: false };
      return { text: JSON.stringify(answer(JSON.parse(c.text))), truncated: false };
    };
    const { stores, hub, m, runtime, call: tool } = await setup({ callModel: call });
    const p = runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" });
    await stores.messages.append([msg("s-alice", "r1", "user", "私は東京に住んでいるよ", 0)]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    mode = "down";
    await stores.messages.append([msg("s-alice", "r2", "user", "先週大阪に引っ越したんだ", 10)]);
    hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    mode = "ok";
    await stores.messages.append([msg("s-alice", "r3", "user", "今日はいい天気", 20)]);
    hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r3", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    // r1 は答えが使えず飛ばし、r2 は止まっていた分を後から取り込んだ
    const out = await tool("recall", { query: "どこに住んでいる" }, other, p);
    expect(out).toContain("ユーザーは大阪に住んでいる");
    expect(out).not.toContain("東京に住んでいる（");
  });

  it("shrinks what it sends when the model is too small, and keeps no facts from outsiders' runs", async () => {
    const seen: number[] = [];
    const call: CallModel = async (c) => {
      seen.push(c.text.length);
      if (c.text.length > 6_000) throw Object.assign(new Error("内容が長く、モデルに入りません"), { details: { reason: "too_long" } });
      return { text: JSON.stringify(answer(JSON.parse(c.text))), truncated: false };
    };
    const { stores, m, runtime, call: tool } = await setup({ callModel: call });
    const p = runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" });
    const long = Array.from({ length: 12 }, (_, i) => msg("s-alice", "r1", i % 2 ? "assistant" : "user", (i === 0 ? "私は東京に住んでいるよ。" : "") + "あ".repeat(2_000), i));
    const line: MessageAuthor = { type: "channel", pluginId: "line", channelId: "c", senderId: "x", name: "LINE" };
    await stores.messages.append([...long, msg("s-bob", "r2", "user", "先週大阪に引っ越したんだ", 30, { author: line }), msg("s-bob", "r2", "assistant", "大阪に引っ越したんですね", 31)]);
    await m.driver.discover(p, AbortSignal.timeout(5000));
    await m.idle();
    expect(seen.slice(0, 3).map((n) => n > 6_000)).toEqual([true, true, false]);
    const out = await tool("recall", { query: "どこに住んでいる" }, other, p);
    expect(out).toContain("ユーザーは東京に住んでいる");
    expect(out).not.toContain("ユーザーは大阪に住んでいる");
  });

  it("re-embeds memories later when the API is down right after a model change", async () => {
    const model = fakeModel(answer);
    const { stores, hub, m, runtime } = await setup({ callModel: model.call });
    await stores.messages.append([msg("s-alice", "r1", "user", "私は東京に住んでいるよ", 0)]);
    await m.driver.discover(runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" }), AbortSignal.timeout(5000));
    await m.idle();
    down = true;
    await expect(m.driver.discover(runtime({ baseUrl: base, embedModel: "other-model", ingestModel: "cloud" }), AbortSignal.timeout(5000))).rejects.toThrow();
    await m.idle();
    down = false;
    embedded = [];
    await stores.messages.append([msg("s-alice", "r2", "user", "今日はいい天気なので散歩に行ってきます", 10)]);
    hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    expect(embedded).toContain("ユーザーは東京に住んでいる");
    expect(model.calls).toHaveLength(2);
  });

  it("refuses an unknown model", async () => {
    const { m, runtime } = await setup({ callModel: fakeModel(answer).call });
    await expect(m.driver.discover(runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "nope" }), AbortSignal.timeout(5000))).rejects.toThrow("見つかりません");
  });
});

describe("自動で添える記録", () => {
  const facts = (input: { messages: { n: number; from: string; text: string }[] }) => {
    const user = input.messages.find((m) => m.from === "ユーザー")!;
    return { episode: { summary: `要約：${user.text}`, decisions: [], open_items: [], entities: [] }, facts: [{ op: "add", scope: "user", kind: "preference", text: user.text.replace("私は", "ユーザーは"), message: user.n, quote: user.text, confidence: 0.9 }] };
  };
  const call: CallModel = async (c) => ({ text: JSON.stringify(facts(JSON.parse(c.text))), truncated: false });

  async function ready(tools: string[] = ["recall", "read_memory"]) {
    const t = await setup({ callModel: call });
    await t.stores.agents.upsert({ id: "bob", name: "開発", kind: "bot", tools: [{ providerId: "memory", include: tools }] } as unknown as AgentProfile);
    await t.stores.messages.append([msg("s-alice", "r1", "user", "私は家計簿アプリのデータベースにSQLiteを使いたい", 0)]);
    const p = t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" });
    await t.m.driver.discover(p, AbortSignal.timeout(5000));
    await t.m.idle();
    return { ...t, p };
  }
  const ask = (m: LongTermMemory, text: string, agentId = "bob", sessionId = "s-bob") => m.turn.recall({ agentId, sessionId, text, signal: AbortSignal.timeout(5000) });

  it("adds close memories and leaves small talk alone", async () => {
    const { m } = await ready();
    const out = await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい");
    expect(out).toMatch(/^会話から自動で探した過去の記録です。/);
    expect(out).toContain("ユーザーは家計簿アプリのデータベースにSQLiteを使いたい（2026-11-03 から）");
    expect(await ask(m, "おはようございます")).toBeUndefined();
    // 要約に近い問いなら、やりとりも出て、全文の読み方を添える
    const ep = await ask(m, "要約：私は家計簿アプリのデータベースにSQLiteを使いたい");
    expect(ep).toContain("[r1] 2026-11-03 Bot「秘書」の会話：要約：");
    expect(ep).toContain("read_memory");
  });

  it("only works for Bots that may use recall", async () => {
    const { m } = await ready(["read_memory"]);
    expect(await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい")).toBeUndefined();
    expect(await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい", "alice", "s-alice2")).toBeUndefined();
  });

  it("does not repeat what it added in recent turns", async () => {
    const { stores, m } = await ready();
    const first = await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい");
    await stores.messages.append([{ ...msg("s-bob", "r5", "user", "家計簿", 10), recall: first! }]);
    expect(await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい")).toBeUndefined();
  });

  it("uses the draft's result when the sent text is almost the same", async () => {
    const { m } = await ready();
    embedded = [];
    m.turn.draft({ agentId: "bob", sessionId: "s-bob", text: "ユーザーは家計簿アプリのデータベースにSQLiteを使いた" });
    await new Promise((r) => setTimeout(r, 50));
    const n = embedded.length;
    expect(n).toBe(1);
    const out = await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい");
    expect(out).toContain("SQLite");
    expect(embedded.length).toBe(n);
    // 違う文なら探し直す
    m.turn.draft({ agentId: "bob", sessionId: "s-bob", text: "まったく別の話" });
    await new Promise((r) => setTimeout(r, 50));
    await ask(m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい");
    expect(embedded.length).toBe(n + 2);
  });

  it("leaves out runs from external chats and deleted conversations, and drafts that arrive after sending", async () => {
    const { stores, hub, m } = await ready();
    const line: MessageAuthor = { type: "channel", pluginId: "line", channelId: "c", senderId: "x", name: "LINE" };
    await stores.messages.append([msg("s-alice", "r2", "user", "旅行の行き先は箱根にしよう", 5, { author: line })]);
    hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 20));
    await m.idle();
    expect(await ask(m, "要約：旅行の行き先は箱根にしよう")).toBeUndefined();

    m.turn.draft({ agentId: "bob", sessionId: "s-bob", text: "要約：私は家計簿アプリのデータベースにSQLiteを使いたい" });
    await new Promise((r) => setTimeout(r, 50));
    // 探した後で会話が消えた
    await stores.sessions.delete("s-alice");
    const out = await ask(m, "要約：私は家計簿アプリのデータベースにSQLiteを使いたい");
    expect(out ?? "").not.toContain("[r1]");

    embedded = [];
    m.turn.draft({ agentId: "bob", sessionId: "s-bob", text: "要約：私は家計簿アプリのデータベースにSQLiteを使いたい" });
    await new Promise((r) => setTimeout(r, 50));
    expect(embedded).toEqual([]);
    // 別の文なら探す
    m.turn.draft({ agentId: "bob", sessionId: "s-bob", text: "まったく別の話題について" });
    await new Promise((r) => setTimeout(r, 50));
    expect(embedded).toHaveLength(1);
  });

  it("adds the conversations of a past day it is asked about, but not for requests that only mention a date", async () => {
    const { m } = await ready();
    expect(await ask(m, "2026年11月3日に何の話をしたっけ？")).toContain("[r1] 2026-11-03");
    expect(await ask(m, "2026年11月4日に何の話をしたっけ？")).toBeUndefined();
    expect(await ask(m, "2026年11月3日にリマインドして")).toBeUndefined();
    // ふつうの検索で見つかる事実は、日付があっても出す
    const out = await ask(m, "2026年11月3日に決めた、ユーザーは家計簿アプリのデータベースにSQLiteを使いたい");
    expect(out).toContain("SQLiteを使いたい（2026-11-03 から）");
    expect(out).toContain("[r1]");
  });

  it("checks the memories it showed against the conversation, and shelves what may be needed next", async () => {
    const inputs: { known_facts: { id: string; text: string; used?: boolean }[] }[] = [];
    const next: CallModel = async (c) => {
      const input = JSON.parse(c.text);
      inputs.push(input);
      return { text: JSON.stringify({ ...facts(input), next: ["ユーザーは家計簿アプリのデータベースにSQLiteを使いたい", "要約：私は家計簿アプリのデータベースにSQLiteを使いたい"] }), truncated: false };
    };
    const t = await setup({ callModel: next, tuning: { shelfBonus: 1 } });
    await t.stores.agents.upsert({ id: "bob", name: "開発", kind: "bot", tools: [{ providerId: "memory", include: ["recall", "read_memory"] }] } as unknown as AgentProfile);
    await t.stores.messages.append([msg("s-alice", "r1", "user", "私は家計簿アプリのデータベースにSQLiteを使いたい", 0)]);
    await t.m.driver.discover(t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", rerankModel: "ruri-v3-reranker-310m", ingestModel: "cloud" }), AbortSignal.timeout(5000));
    await t.m.idle();
    const shown = await ask(t.m, "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい");
    const factId = /\[(fact_[0-9a-f]+)\]/.exec(shown!)![1]!;
    // 埋め込みが遠ければ、棚が空のうちは何も添えない
    const far = "夕飯の献立をアプリで管理したい";
    expect(await ask(t.m, far)).toBeUndefined();

    // 添えた記憶を使ったやりとりが終わると、取り込みで照らし合わせ、次に要りそうなものを棚に置く
    const now = new Date().toISOString();
    await t.stores.messages.append([
      { ...msg("s-bob", "r9", "user", "今回はPostgresにしようかな", 0), createdAt: now, receivedAt: now, recall: shown!.split("\n").filter((l) => !l.startsWith("- [") || l.includes(factId)).join("\n") },
      { ...msg("s-bob", "r9", "assistant", "Postgres ですね", 0), createdAt: now, receivedAt: now },
    ]);
    t.hub.publish({ sessionId: "s-bob", agentId: "bob", event: { type: "run.completed", runId: "r9", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 30));
    await t.m.idle();
    expect(inputs.at(-1)!.known_facts[0]).toMatchObject({ text: "ユーザーは家計簿アプリのデータベースにSQLiteを使いたい", used: true });

    // 棚にあるものは、近さが足りなくても候補になり、並べ直しで残れば出る（直近に添えたものは出さない）
    await t.stores.messages.append([{ ...msg("s-bob", "r10", "user", "x", 0), createdAt: now, receivedAt: now }]);
    const shelved = await ask(t.m, far);
    expect(shelved ?? "").not.toContain(factId);
    expect(shelved).toContain("[r1]");
    // 棚は、その会話のものだけ。リセットすると消える
    expect(await ask(t.m, far, "bob", "s-bob2")).toBeUndefined();
    t.hub.publish({ agentId: "bob", event: { type: "chat.reset", sessionId: "s-bob" } });
    await new Promise((r) => setTimeout(r, 30));
    await t.m.idle();
    expect(await ask(t.m, far)).toBeUndefined();
  });

  it("measures text difference", () => {
    expect(textDiff("abc", "abc")).toBe(0);
    expect(textDiff("abcd", "abce")).toBe(0.25);
    expect(textDiff("", "a")).toBe(1);
  });
});

describe("夜の整理", () => {
  it("merges duplicate facts, writes the user profile, and skips groups it already reviewed", async () => {
    const systems: string[] = [];
    const call: CallModel = async (c) => {
      systems.push(c.system.slice(0, 20));
      if (c.system.includes("整理する係")) return { text: JSON.stringify({ actions: [{ op: "merge", keep: "F2", drop: ["F1"] }] }), truncated: false };
      if (c.system.includes("ユーザー像")) return { text: "- 好み：浅煎りのコーヒー", truncated: false };
      const input = JSON.parse(c.text);
      const user = input.messages.find((m: { from: string }) => m.from === "ユーザー");
      return { text: JSON.stringify({ episode: { summary: user.text }, facts: [{ op: "add", scope: "user", kind: "preference", text: user.text.replace("私は", "ユーザーは"), message: user.n, quote: user.text, confidence: 0.9 }] }), truncated: false };
    };
    const t = await setup({ callModel: call });
    await t.stores.messages.append([msg("s-alice", "r1", "user", "私は浅煎りのコーヒーが好き", 0), msg("s-bob", "r2", "user", "私は浅煎りのコーヒーが好きです", 10)]);
    await t.m.driver.discover(t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" }), AbortSignal.timeout(5000));
    await t.m.idle();
    expect(await t.call("read_memory", { id: "profile" })).toContain("まだユーザー像はありません");

    expect(await t.m.consolidate()).toEqual({ groups: 1, merged: 1, superseded: 0, expired: 0, profile: true });
    const found = await t.call("recall", { query: "ユーザーは浅煎りのコーヒーが好き" });
    expect(found).toContain("ユーザーは浅煎りのコーヒーが好きです");
    expect(found).not.toMatch(/ユーザーは浅煎りのコーヒーが好き（/);
    expect(await t.call("read_memory", { id: "profile" })).toContain("- 好み：浅煎りのコーヒー");

    // 同じ組と、変わっていない事実からのユーザー像は、もう作らない
    systems.length = 0;
    expect(await t.m.consolidate()).toEqual({ groups: 0, merged: 0, superseded: 0, expired: 0, profile: false });
    expect(systems).toEqual([]);

    // ユーザー像の元にした会話を消すと、作り直すまで出さない。まとめられていた事実は戻る
    t.hub.publish({ agentId: "bob", event: { type: "session.deleted", sessionId: "s-bob" } });
    await new Promise((r) => setTimeout(r, 30));
    await t.m.idle();
    expect(await t.call("read_memory", { id: "profile" }, t.ctx("alice", "s-alice"))).toContain("まだユーザー像はありません");
    expect(await t.call("recall", { query: "ユーザーは浅煎りのコーヒーが好き" }, t.ctx("alice", "s-alice"))).toMatch(/ユーザーは浅煎りのコーヒーが好き（/);
  });

  it("uses consolidateModel for nightly consolidation and profile when set", async () => {
    const used: { sessionId: string; modelId: string }[] = [];
    const call: CallModel = async (c) => {
      used.push({ sessionId: c.sessionId, modelId: c.modelId });
      if (c.system.includes("整理する係")) return { text: JSON.stringify({ actions: [{ op: "merge", keep: "F2", drop: ["F1"] }] }), truncated: false };
      if (c.system.includes("ユーザー像")) return { text: "- 好み：浅煎りのコーヒー", truncated: false };
      const input = JSON.parse(c.text);
      const user = input.messages.find((m: { from: string }) => m.from === "ユーザー");
      return { text: JSON.stringify({ episode: { summary: user.text }, facts: [{ op: "add", scope: "user", kind: "preference", text: user.text.replace("私は", "ユーザーは"), message: user.n, quote: user.text, confidence: 0.9 }] }), truncated: false };
    };
    const t = await setup({ callModel: call });
    await t.stores.models.upsert({ id: "nightly-strong" } as unknown as ModelConfig);
    await t.stores.messages.append([msg("s-alice", "r1", "user", "私は浅煎りのコーヒーが好き", 0), msg("s-bob", "r2", "user", "私は浅煎りのコーヒーが好きです", 10)]);
    await expect(
      t.m.driver.discover(t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud", consolidateModel: "missing" }), AbortSignal.timeout(5000)),
    ).rejects.toThrow("夜の整理に使うモデル");
    await t.m.driver.discover(t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud", consolidateModel: "nightly-strong" }), AbortSignal.timeout(5000));
    await t.m.idle();
    expect(await t.m.consolidate()).toEqual({ groups: 1, merged: 1, superseded: 0, expired: 0, profile: true });
    expect(used.filter((u) => u.sessionId.startsWith("memory_alice") || u.sessionId.startsWith("memory_bob")).every((u) => u.modelId === "cloud")).toBe(true);
    expect(used.filter((u) => u.sessionId === "memory_nightly" || u.sessionId === "memory_profile")).toEqual([
      { sessionId: "memory_nightly", modelId: "nightly-strong" },
      { sessionId: "memory_profile", modelId: "nightly-strong" },
    ]);
  });
});

describe("覚える・忘れる・画面から直す", () => {
  const call: CallModel = async (c) => {
    const input = JSON.parse(c.text);
    const user = input.messages.find((m: { from: string }) => m.from === "ユーザー");
    return { text: JSON.stringify({ episode: { summary: user.text }, facts: [{ op: "add", scope: "user", kind: "preference", text: user.text.replace("私は", "ユーザーは"), message: user.n, quote: user.text, confidence: 0.9 }] }), truncated: false };
  };
  async function ready(origins?: Record<string, MessageAuthor>) {
    const t = await setup({ callModel: call, ...(origins ? { origins } : {}) });
    await t.stores.messages.append([msg("s-alice", "r1", "user", "私は浅煎りのコーヒーが好き", 0)]);
    await t.m.driver.discover(t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", ingestModel: "cloud" }), AbortSignal.timeout(5000));
    await t.m.idle();
    return t;
  }

  it("remembers what the user asked to, but not in topic chats, and forgets by id", async () => {
    const t = await ready();
    await t.stores.messages.append([msg("s-bob", "r5", "user", "朝はコーヒーを飲まないって覚えておいて", 5)]);
    const ctx = { ...t.ctx("bob", "s-bob"), runId: "r5" };
    const said = await t.call("remember", { text: "ユーザーは朝はコーヒーを飲まない" }, ctx);
    const id = /\[(fact_[0-9a-f]+)\]/.exec(said)![1]!;
    const found = await t.call("recall", { query: "ユーザーは朝はコーヒーを飲まない" });
    expect(found).toContain(`- [${id}] ユーザーは朝はコーヒーを飲まない`);
    const [view] = (await t.m.admin.facts("current")).filter((f) => f.id === id);
    expect(view).toMatchObject({ quote: "朝はコーヒーを飲まないって覚えておいて", confidence: 1, source: { link: { kind: "bot", botId: "bob" } } });
    expect(view!.editedByUser).toBeTruthy();
    await expect(t.call("remember", { text: "ユーザーは紅茶が好き" }, { ...t.ctx("chat", "s-chat"), runId: "r6" })).rejects.toThrow("チャット");
    // 予定などで、その実行にユーザーの発言がなければ断る
    await expect(t.call("remember", { text: "ユーザーは紅茶が好き" }, { ...t.ctx("bob", "s-bob"), runId: "r-schedule" })).rejects.toThrow("ユーザーの発言がありません");

    expect(await t.call("forget", { id }, ctx)).toContain("忘れました");
    expect(await t.call("recall", { query: "ユーザーは朝はコーヒーを飲まない" })).not.toContain(id);
    await expect(t.call("forget", { id }, ctx)).rejects.toThrow("ありません");
  });

  it("takes only this bot's work rules from another bot's request that the user started", async () => {
    const origins: Record<string, MessageAuthor> = { bob: { type: "user" } };
    const t = await ready(origins);
    const from = { type: "agent", agentId: "alice", name: "秘書", reply: false, expectsReply: true } as const;
    await t.stores.messages.append([
      msg("s-bob", "r7", "user", "ユーザーから：これからは自宅での予定に移動の予定を足さないで", 7, { author: from }),
      msg("s-bob", "r8", "user", "移動の予定は足さないことにしました", 8, { author: { ...from, reply: true } }),
      msg("s-bob", "r9", "user", "家にいるときは移動の予定はいらない", 9),
    ]);
    const relay = { ...t.ctx("bob", "s-bob"), runId: "r7" };
    // ユーザーについての事実は、伝言では覚えない
    await expect(t.call("remember", { text: "ユーザーは在宅が多い" }, relay)).rejects.toThrow("ほかの Bot からの依頼では覚えられません");
    const said = await t.call("remember", { text: "自宅での予定には移動の予定を足さない", kind: "procedure", scope: "agent" }, relay);
    const own = /\[(fact_[0-9a-f]+)\]/.exec(said)![1]!;
    const [view] = (await t.m.admin.facts("current")).filter((f) => f.id === own);
    expect(view).toMatchObject({ scope: "agent", agentId: "bob", quote: "ユーザーから：これからは自宅での予定に移動の予定を足さないで" });
    // Bot の返信や、本人が始めていないやりとりからは覚えない
    await expect(t.call("remember", { text: "x", scope: "agent" }, { ...relay, runId: "r8" })).rejects.toThrow("ユーザーの発言がありません");
    origins.bob = { type: "event", name: "朝", scheduleId: "sch1", instruction: "予定を確かめる", instructionBy: "user" };
    await expect(t.call("remember", { text: "x", scope: "agent" }, relay)).rejects.toThrow("ユーザーの発言がありません");
    origins.bob = { type: "user" };

    // 忘れるのも、伝言ではこの Bot の仕事の事実だけ
    const user = (await t.m.admin.facts("current")).find((f) => f.scope === "user")!;
    await expect(t.call("forget", { id: user.id }, relay)).rejects.toThrow("この Bot の仕事の事実だけ");
    await expect(t.call("forget", { id: user.id }, { ...relay, runId: "r8" })).rejects.toThrow("ユーザーの発言がありません");
    expect(await t.call("forget", { id: own }, relay)).toContain("忘れました");
    // 本人と直接話しているなら、ユーザーの事実も忘れられる
    expect(await t.call("forget", { id: user.id }, { ...relay, runId: "r9" })).toContain("忘れました");
  });

  it("lets the user edit, forget and restore facts, and stops making facts from a forgotten quote", async () => {
    const t = await ready();
    const [f] = await t.m.admin.facts("current");
    expect(f).toMatchObject({ text: "ユーザーは浅煎りのコーヒーが好き", status: "current", quote: "私は浅煎りのコーヒーが好き", source: { place: "Bot「秘書」の会話", link: { kind: "bot", botId: "alice" } } });
    expect(await t.m.admin.status()).toMatchObject({ active: true, ingest: true, runs: 1, facts: 1, pending: 0 });

    const edited = await t.m.admin.edit(f!.id, "ユーザーは浅煎りのコーヒーが大好き");
    expect(edited.editedByUser).toBeTruthy();
    expect(await t.call("recall", { query: "ユーザーは浅煎りのコーヒーが大好き" })).toContain("大好き");

    expect((await t.m.admin.forget(f!.id)).status).toBe("forgotten");
    expect(await t.m.admin.facts("current")).toEqual([]);
    expect((await t.m.admin.facts("past"))[0]).toMatchObject({ id: f!.id, status: "forgotten" });
    await expect(t.m.admin.edit(f!.id, "x")).rejects.toThrow("今も成り立つ");

    // 同じ発言を取り込み直しても、事実は作らない
    await t.stores.messages.append([msg("s-alice", "r2", "user", "私は浅煎りのコーヒーが好き", 10)]);
    t.hub.publish({ sessionId: "s-alice", agentId: "alice", event: { type: "run.completed", runId: "r2", usage: emptyUsage() } });
    await new Promise((r) => setTimeout(r, 30));
    await t.m.idle();
    expect(await t.m.admin.facts("current")).toEqual([]);

    expect((await t.m.admin.restore(f!.id)).status).toBe("current");
    expect((await t.m.admin.facts("current")).map((x) => x.id)).toEqual([f!.id]);
    await expect(t.m.admin.restore(f!.id)).rejects.toThrow("忘れさせた");
  });
});

describe("忘れさせた引用", () => {
  it("stops facts quoting part of a forgotten message, but not very short quotes", () => {
    const ix = new MemoryIndex(":memory:");
    const base = { scope: "user" as const, agentId: "bob", kind: "preference", sourceMessageId: "m", sourceRunId: "r", sourceSessionId: "s", validFrom: "2026-12-01T00:00:00.000Z", dependsOn: [], confidence: 1, recallCount: 0, createdAt: "2026-12-01T00:00:00.000Z", vector: new Float32Array(2) };
    const quote = "朝はコーヒーを飲まないって覚えておいて";
    ix.addFacts([{ ...base, id: "f1", text: "a", quote }, { ...base, id: "f2", text: "b", quote }]);
    ix.forgetFact("f1", normalize(quote), "2026-12-02T00:00:00.000Z");
    expect(ix.isForgotten(normalize("朝はコーヒーを飲まない"))).toBe(true);
    expect(ix.isForgotten(normalize("朝は"))).toBe(false);
    ix.close();
  });
});

describe("記憶係", () => {
  it("searches again and reads, then answers with sources it actually saw", async () => {
    const seen: string[] = [];
    const replies = [
      JSON.stringify({ search: "家計簿アプリのデータベース" }),
      // 崩れた JSON は答えにせず、言い直させる
      '{"answer": "途中',
      JSON.stringify({ read: "[r1]" }),
      JSON.stringify({ answer: "11月3日に、秘書との会話で SQLite を使うと話していました。", sources: ["r1", "run_unknown"] }),
    ];
    const call: CallModel = async (c) => {
      seen.push(JSON.parse(c.text).notes);
      return { text: replies.shift()!, truncated: false };
    };
    const t = await setup({ callModel: call });
    await t.stores.messages.append([msg("s-alice", "r1", "user", "家計簿アプリのデータベースはSQLiteにしよう", 0), msg("s-alice", "r1", "assistant", "SQLite で作ります", 1)]);
    const p = t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", recallModel: "cloud" });
    await t.m.driver.discover(p, AbortSignal.timeout(5000));
    await t.m.idle();
    const out = await t.call("recall", { query: "DB は何にしたっけ" }, t.ctx("bob", "s-bob"), p);
    expect(out).toContain("記憶係のまとめ：\n11月3日に、秘書との会話で SQLite を使うと話していました。");
    expect(out).toContain("根拠：\n- [r1] ");
    expect(out).not.toContain("run_unknown");
    expect(seen).toHaveLength(4);
    expect(seen[1]).toContain("検索「家計簿アプリのデータベース」の結果");
    expect(seen[2]).toContain("答えを読めませんでした");
    expect(seen[3]).toContain("[r1] の全文");
  });

  it("falls back to the search results when the model fails", async () => {
    const t = await setup({ callModel: async () => Promise.reject(new Error("down")) });
    await t.stores.messages.append([msg("s-alice", "r1", "user", "家計簿アプリのデータベースはSQLiteにしよう", 0)]);
    const p = t.runtime({ baseUrl: base, embedModel: "ruri-v3-310m", recallModel: "cloud" });
    await t.m.driver.discover(p, AbortSignal.timeout(5000));
    await t.m.idle();
    const out = await t.call("recall", { query: "家計簿アプリのデータベース" }, t.ctx("bob", "s-bob"), p);
    expect(out).toContain("過去の会話：");
    expect(out).toContain("[r1]");
  });
});
