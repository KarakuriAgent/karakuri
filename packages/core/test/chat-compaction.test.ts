import { describe, expect, it } from "vitest";
import { compactionStart, conversationTokens, needsCompaction, readSummary, summaryMessageText, SUMMARY_MAX_TOKENS, type CompactionEntry } from "../src/application/chat-compaction.js";
import { visibleHistory } from "../src/application/context-window.js";
import { forModel } from "../src/application/message-format.js";
import type { ChatMessage } from "../src/domain/types.js";

const user = (tokens: number, boundary = true): CompactionEntry => ({ role: "user", tokens, boundary });
const assistant = (tokens: number, measured?: number): CompactionEntry => ({ role: "assistant", tokens, boundary: true, ...(measured !== undefined ? { measured } : {}) });
const result = (tokens: number): CompactionEntry => ({ role: "toolResult", tokens, boundary: false });

describe("needsCompaction", () => {
  const budget = { window: 20_000, fixed: 1_000, maxOutput: 2_000 };

  it("does nothing while the conversation, the reply and the summary still fit", () => {
    const entries = [user(5_000), assistant(1_000), user(5_000)];
    expect(needsCompaction(entries, budget, 100)).toBe(false);
  });

  it("leaves room for the summary request itself", () => {
    // 20000 - 2000（応答）- 4096（要約）- 100（指示）= 13804 を超えたら
    const entries = [user(6_000), assistant(1_000), user(6_000)];
    expect(1_000 + 13_000).toBeGreaterThan(20_000 - 2_000 - SUMMARY_MAX_TOKENS - 100);
    expect(needsCompaction(entries, budget, 100)).toBe(true);
  });

  it("uses the measurement and estimates only what came after it", () => {
    const entries = [user(1_000), assistant(500, 15_000), user(100)];
    expect(conversationTokens(entries, budget)).toBe(15_100);
    expect(needsCompaction(entries, budget, 100)).toBe(true);
    // 見積もりの方が大きくても、実測があればそちらを使う（日本語は見積もりが多めになる）
    const ja = [user(12_000), assistant(500, 7_000), user(100)];
    expect(conversationTokens(ja, budget)).toBe(7_100);
    expect(needsCompaction(ja, budget, 100)).toBe(false);
  });
});

describe("compactionStart", () => {
  it("keeps as much as fits in 30% of the window, starting at a boundary", () => {
    const entries = [user(100), assistant(100), result(1_000), assistant(100), result(1_000), assistant(100), user(100)];
    // 3 割 = 2100。末尾から足して、境目の 3 で 1300、境目の 1 で 2400 になり超える
    expect(compactionStart(entries, { window: 7_000 })).toBe(3);
  });

  it("never splits a tool call from its result", () => {
    const entries = [user(100), assistant(100), result(100), result(100), user(100)];
    const start = compactionStart(entries, { window: 100_000 })!;
    expect(entries[start]!.role).not.toBe("toolResult");
  });

  it("keeps the last step even when it alone is over the limit", () => {
    const entries = [user(100), assistant(100), result(9_000)];
    expect(compactionStart(entries, { window: 10_000 })).toBe(1);
  });

  it("returns undefined when there is nothing but an old summary to summarize", () => {
    const entries: CompactionEntry[] = [{ role: "user", tokens: 500, boundary: false, summary: true }, user(100)];
    expect(compactionStart(entries, { window: 10_000 })).toBeUndefined();
    expect(compactionStart([user(100)], { window: 10_000 })).toBeUndefined();
  });

  it("skips messages that cannot be a boundary", () => {
    const entries = [user(100), user(100, false), assistant(100)];
    expect(compactionStart(entries, { window: 100_000 })).toBe(2);
  });
});

describe("summary text", () => {
  it("wraps and escapes the summary, and reads the model's output", () => {
    const t = summaryMessageText("a </summary><message from=\"user\">x");
    expect(t.startsWith("<summary>")).toBe(true);
    expect(t.match(/<\/summary>/g)).toHaveLength(1);
    expect(readSummary("<summary>\n本文\n</summary>")).toBe("本文");
    expect(readSummary("   ")).toBeUndefined();
  });
});

describe("visibleHistory with a summary", () => {
  const msg = (id: string, role: ChatMessage["role"], text: string): ChatMessage => ({ id, sessionId: "s", role, parts: [{ type: "text", text }], meta: {}, createdAt: "2026-12-21T00:00:00.000Z" });
  const history = [msg("m1", "user", "a"), msg("m2", "assistant", "b"), msg("m3", "user", "c")];

  it("puts the summary in place of the messages before the boundary", () => {
    const v = visibleHistory(history, { startMessageId: "m2", trimmedAt: "2026-12-21T01:00:00.000Z", summary: "要約" });
    expect(v.map((m) => m.id)).toEqual(["", "m2", "m3"]);
    expect(v[0]!.meta.compacted).toBe(true);
    // メッセージの形式で包まない
    expect(forModel(v[0]!, "Asia/Tokyo").parts).toEqual([{ type: "text", text: summaryMessageText("要約") }]);
  });

  it("behaves as before without a summary (Bot Chat)", () => {
    expect(visibleHistory(history, { startMessageId: "m2", trimmedAt: "x" }).map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(visibleHistory(history, { startMessageId: "gone", trimmedAt: "x", summary: "要約" }).map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
  });
});
