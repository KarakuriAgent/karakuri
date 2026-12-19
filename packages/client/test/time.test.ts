import { describe, expect, it } from "vitest";
import { timeLabel } from "../src/time";

const at = (d: Date) => ({ createdAt: d.toISOString(), meta: {} });
const now = new Date(2026, 11, 20, 15, 0);

describe("timeLabel", () => {
  it("最初の発言は今日なら時刻だけ", () => {
    expect(timeLabel(at(new Date(2026, 11, 20, 9, 5)), undefined, now)).toBe("9:05");
  });
  it("30 分より短い間は出さない", () => {
    expect(timeLabel(at(new Date(2026, 11, 20, 9, 29)), at(new Date(2026, 11, 20, 9, 0)), now)).toBeUndefined();
    expect(timeLabel(at(new Date(2026, 11, 20, 9, 30)), at(new Date(2026, 11, 20, 9, 0)), now)).toBe("9:30");
  });
  it("今日でなければ日付を付け、年が違えば年も付ける", () => {
    expect(timeLabel(at(new Date(2026, 0, 3, 21, 40)), undefined, now)).toBe("1月3日 21:40");
    expect(timeLabel(at(new Date(2025, 11, 31, 0, 0)), undefined, now)).toBe("2025年12月31日 0:00");
  });
  it("通話の始まりと終わりには出さない", () => {
    expect(timeLabel({ ...at(new Date(2026, 11, 20, 9, 0)), meta: { call: { event: "started" } } }, undefined, now)).toBeUndefined();
  });
});
