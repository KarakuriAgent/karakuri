import { describe, expect, it } from "vitest";
import { agentMessageTitle, durationJa, eventMessageTitle, isLongText, replyText, sentToAgent, toLocalDateTime, usageText } from "../src/messages";

describe("message display", () => {
  it("removes the end-of-session tag and strips only lowercase voice tags on voice replies", () => {
    expect(replyText("[[END_SESSION]]またね [OK] [whispers]  \n", false)).toBe("またね [OK] [whispers]");
    expect(replyText("[END_SESSION] [whispers]またね [OK]", true)).toBe("またね [OK]");
    expect(replyText("こんにちは [gentle, br", true, true)).toBe("こんにちは");
  });

  it("shows usage only when tokens were counted", () => {
    expect(usageText(undefined)).toBeUndefined();
    expect(usageText({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0 })).toBeUndefined();
    expect(usageText({ input: 1200, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 1230, costUsd: 0 })).toBe("1,200 → 30 tok");
    expect(usageText({ input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, costUsd: 0.00012 })).toBe("1 → 2 tok · $0.0001");
  });

  it("writes durations in Japanese", () => {
    expect([durationJa(5), durationJa(60), durationJa(75)]).toEqual(["5秒", "1分", "1分15秒"]);
  });

  it("names bot-to-bot messages by kind", () => {
    const a = { type: "agent" as const, agentId: "a", name: "旧名", reply: false };
    expect(agentMessageTitle(a, { name: "秘書" })).toBe("秘書 からの依頼");
    expect(agentMessageTitle({ ...a, reply: true })).toBe("旧名 からの返信");
    expect(agentMessageTitle({ ...a, expectsReply: false })).toBe("旧名 からの連絡");
    expect(eventMessageTitle({ type: "event", name: "朝", scheduleId: "s" })).toBe("予定「朝」");
    expect(eventMessageTitle({ type: "event", name: "GitHub" })).toBe("「GitHub」からの知らせ");
  });

  it("finds the bot a message is sent to by id or name", () => {
    const bots = [{ id: "sec", name: "秘書" }, { id: "dev", name: "Dev" }];
    expect(sentToAgent({ target: "@SEC", message: "x" }, bots)).toEqual({ bot: bots[0], title: "秘書 に依頼", text: "x" });
    expect(sentToAgent({ target: "dev", expects_reply: false }, bots).title).toBe("Dev に連絡");
    expect(sentToAgent({ target: "誰か" }, bots)).toEqual({ bot: undefined, title: "誰か に依頼", text: "" });
    expect(sentToAgent(undefined, bots).title).toBe("Bot に依頼");
  });

  it("folds long text", () => {
    expect(isLongText("短い")).toBe(false);
    expect(isLongText("a\nb\nc\nd\ne")).toBe(true);
    expect(isLongText("あ".repeat(161))).toBe(true);
  });

  it("turns a date-time into local input form", () => {
    const d = new Date(2026, 11, 20, 9, 5);
    expect(toLocalDateTime(d.toISOString())).toBe("2026-12-20T09:05");
    expect(toLocalDateTime("nope")).toBe("");
  });
});
