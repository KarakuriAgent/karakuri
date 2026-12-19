import { describe, expect, it, vi } from "vitest";
import { ApiError, applyEvent, connectEvents, createApi, createAttention, parseSSE, type BotView, type HttpPort, type LiveState, type PresencePort, type ServerEvent, type ToolApproval, type ToolQuestion } from "../src";

const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
      c.close();
    },
  });

const presence = (o: Partial<PresencePort> = {}): PresencePort => ({ visible: () => true, lastInputAt: () => Date.now(), onVisibleChange: () => () => {}, ...o });

describe("createApi", () => {
  it("サーバーの URL と認証のヘッダーを付けて呼ぶ", async () => {
    const calls: { url: string; headers: Record<string, string>; credentials: string }[] = [];
    const http: HttpPort = {
      baseUrl: "https://k.example",
      credentials: "omit",
      fetch: async (url, init) => {
        calls.push({ url, headers: init.headers, credentials: init.credentials });
        return new Response(JSON.stringify({ sub: "u" }), { status: 200 });
      },
    };
    const api = createApi({ http, auth: { headers: async () => ({ authorization: "Bearer krk_x" }), unauthorized: () => {} } });
    expect(await api.me()).toEqual({ sub: "u" });
    expect(calls[0]).toEqual({ url: "https://k.example/v1/me", headers: { authorization: "Bearer krk_x" }, credentials: "omit" });
  });

  it("401 なら unauthorized を呼び、ApiError を投げる", async () => {
    const unauthorized = vi.fn();
    const api = createApi({ http: { baseUrl: "", credentials: "same-origin", fetch: async () => new Response("", { status: 401 }) }, auth: { headers: () => ({}), unauthorized } });
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).toHaveBeenCalledOnce();
  });

  it("エラーの中身を ApiError にする", async () => {
    const api = createApi({
      http: { baseUrl: "", credentials: "same-origin", fetch: async () => new Response(JSON.stringify({ error: { code: "not_found", message: "ありません" } }), { status: 404 }) },
      auth: { headers: () => ({}), unauthorized: () => {} },
    });
    const e = await api.bots().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 404, code: "not_found", message: "ありません" });
  });
});

describe("parseSSE", () => {
  it("途中で分かれて届いても、イベントごとに分ける", async () => {
    const out: unknown[] = [];
    for await (const e of parseSSE(stream(["data: {\"a\":", "1}\r\n\r\n: ping\n\ndata: {\"b\":2}\n\n"]))) out.push(e);
    expect(out).toEqual([{ a: 1 }, { b: 2 }]);
  });
});

describe("applyEvent", () => {
  const approval = (id: string, runId = "run_1") => ({ id, runId }) as ToolApproval;
  const question = (id: string, runId = "run_1") => ({ id, runId }) as ToolQuestion;
  const ev = (event: object, agentId = "bot_1") => ({ agentId, event }) as unknown as ServerEvent;
  const base: LiveState = { bots: [{ id: "bot_1", state: "idle" } as unknown as BotView], approvals: [], questions: [] };

  it("承認と質問を足し、終わった実行の分を消す", () => {
    let s = applyEvent(base, ev({ type: "approval.requested", approval: approval("a1") }));
    s = applyEvent(s, ev({ type: "question.asked", question: question("q1") }));
    s = applyEvent(s, ev({ type: "approval.requested", approval: approval("a2", "run_2") }));
    expect(s.approvals.map((a) => a.id)).toEqual(["a1", "a2"]);
    s = applyEvent(s, ev({ type: "run.completed", runId: "run_1" }));
    expect(s.approvals.map((a) => a.id)).toEqual(["a2"]);
    expect(s.questions).toEqual([]);
  });

  it("Bot の状態を変える。関係ないイベントでは同じものを返す", () => {
    const s = applyEvent(base, ev({ type: "bot.state", state: "running" }));
    expect(s.bots[0]!.state).toBe("running");
    expect(applyEvent(base, ev({ type: "memory.updating" }))).toBe(base);
    expect(applyEvent(base, ev({ type: "run.failed", runId: "run_9" }))).toBe(base);
  });
});

describe("createAttention", () => {
  it("見えていて、2 分以内に操作したときだけ伝える", () => {
    const notificationsSeen = vi.fn(async () => {});
    let last = Date.now();
    let visible = true;
    const a = createAttention(presence({ visible: () => visible, lastInputAt: () => last }), { notificationsSeen });
    a.reportSeen(["run_1", undefined]);
    expect(notificationsSeen).toHaveBeenLastCalledWith(["run_1"]);
    visible = false;
    a.reportSeen(["run_2"]);
    visible = true;
    last = Date.now() - 3 * 60_000;
    a.reportSeen(["run_3"]);
    expect(notificationsSeen).toHaveBeenCalledOnce();
  });
});

describe("connectEvents", () => {
  it("切れたらつなぎ直し、401 なら止める", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const got: unknown[] = [];
      const events = vi.fn(async function* () {
        n++;
        if (n === 3) throw new ApiError(401, "unauthorized", "");
        yield {} as never;
        yield { agentId: "bot_1", event: { type: "bot.state", state: "idle" } } as never;
      });
      const stop = connectEvents({ api: { events }, presence: presence(), network: { onOnline: () => () => {} } }, (e) => void got.push(e));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(events).toHaveBeenCalledTimes(3);
      expect(got.filter((e) => e === "ready")).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(events).toHaveBeenCalledTimes(3);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("見えるようになったら、待たずにつなぎ直す", async () => {
    vi.useFakeTimers();
    try {
      let onVisible: (v: boolean) => void = () => {};
      const events = vi.fn(async function* () {
        yield {} as never;
      });
      const stop = connectEvents(
        { api: { events }, presence: presence({ onVisibleChange: (fn) => ((onVisible = fn), () => {}) }), network: { onOnline: () => () => {} } },
        () => {},
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toHaveBeenCalledTimes(1);
      onVisible(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
