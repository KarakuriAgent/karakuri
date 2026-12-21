import { describe, expect, it } from "vitest";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, Context, ToolResultMessage, UserMessage } from "@mariozechner/pi-ai";
import { Compactor } from "../src/compaction.js";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const user = (text: string, ts = 1): UserMessage => ({ role: "user", content: [{ type: "text", text }], timestamp: ts });
const call = (id: string, ts = 1): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name: "screen", arguments: {} }],
  api: "x",
  provider: "x",
  model: "x",
  usage,
  stopReason: "toolUse",
  timestamp: ts,
});
const shot = (id: string, size: number): ToolResultMessage => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "screen",
  content: [{ type: "text", text: "画".repeat(size) }],
  isError: false,
  timestamp: 1,
});
const reply = (text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage => ({ ...call("_"), content: [{ type: "text", text }], stopReason });

function make(replies: AssistantMessage[]) {
  const asked: Context[] = [];
  const events: { startMessageId?: string; summary?: string }[] = [];
  const ids = new WeakMap<AgentMessage, string>();
  let n = 0;
  const compactor = new Compactor({
    compaction: { window: 10_000, since: 0, inputMessageId: "in" },
    systemPrompt: "sys",
    tools: [],
    maxOutput: 1_000,
    idOf: (m) => ids.get(m),
    isSummary: () => false,
    call: async (ctx) => {
      asked.push(ctx);
      return replies[n++] ?? reply("", "error");
    },
    onCompacting() {},
    onCompacted: (r) => events.push(r),
    now: () => 100,
  });
  /** PC 操作のように、呼び出しと大きな結果を積み上げる */
  const steps = (k: number, from = 0) =>
    Array.from({ length: k }, (_, i) => {
      const c = call(`c${from + i}`);
      ids.set(c, `a${from + i}`);
      return [c, shot(`c${from + i}`, 1_200)];
    }).flat();
  const prompt = user("PC を操作して");
  ids.set(prompt, "in");
  return { compactor, asked, events, steps, prompt };
}

describe("Compactor during a run", () => {
  it("passes the messages through untouched while they fit", async () => {
    const { compactor, asked, steps, prompt } = make([]);
    const msgs = [prompt, ...steps(2)];
    expect(await compactor.transform(msgs)).toBe(msgs);
    expect(asked).toHaveLength(0);
  });

  it("summarizes once, then keeps the same prefix on later steps", async () => {
    const { compactor, asked, events, steps, prompt } = make([reply("ここまでの作業")]);
    const msgs: AgentMessage[] = [prompt, ...steps(4)];
    const first = await compactor.transform(msgs);
    expect(asked).toHaveLength(1);
    // 要約の依頼は、今の会話の末尾に指示を足しただけ
    expect(asked[0]!.messages.slice(0, -1)).toEqual(msgs);
    expect(events).toHaveLength(1);
    expect(events[0]!.summary).toBe("ここまでの作業");
    expect(events[0]!.startMessageId).toMatch(/^a\d$/);
    expect((first[0] as UserMessage).content).toEqual([{ type: "text", text: expect.stringContaining("ここまでの作業") }]);
    expect(first[1]!.role).toBe("assistant");

    // 次のステップ：要約し直さず、先頭はまったく同じ
    msgs.push(...steps(1, 4));
    const second = await compactor.transform(msgs);
    expect(asked).toHaveLength(1);
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second.length).toBe(first.length + 2);
  });

  it("drops old tool results when the summary fails, and does not ask again in the same run", async () => {
    const { compactor, asked, events, steps, prompt } = make([reply("", "error")]);
    const msgs: AgentMessage[] = [prompt, ...steps(4)];
    const out = await compactor.transform(msgs);
    expect(events).toEqual([{}]);
    const results = out.filter((m) => m.role === "toolResult") as ToolResultMessage[];
    expect((results[0]!.content[0] as { text: string }).text).toContain("省きました");
    // 直近の結果は残す
    expect((results.at(-1)!.content[0] as { text: string }).text).toMatch(/^画+$/);
    // 元のメッセージは変えない
    expect(((msgs[2] as ToolResultMessage).content[0] as { text: string }).text).toMatch(/^画+$/);

    msgs.push(...steps(1, 4));
    await compactor.transform(msgs);
    expect(asked).toHaveLength(1);
  });

  it("never throws", async () => {
    const compactor = new Compactor({
      compaction: { window: 10_000, since: 0, inputMessageId: "in" },
      systemPrompt: "sys",
      tools: [],
      maxOutput: 1_000,
      idOf: () => {
        throw new Error("boom");
      },
      isSummary: () => false,
      call: async () => reply("x"),
      onCompacting() {},
      onCompacted() {},
    });
    const msgs = [user("x".repeat(100))];
    expect(await compactor.transform(msgs)).toBe(msgs);
  });
});
