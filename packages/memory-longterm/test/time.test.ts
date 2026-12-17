import { describe, expect, it } from "vitest";
import { asksAboutPast, parseTimeRange } from "../src/time.js";

// 2026-12-18（金）09:00 JST
const now = new Date("2026-12-18T00:00:00Z");
const p = (t: string) => parseTimeRange(t, now, "Asia/Tokyo");

describe("parseTimeRange", () => {
  it("reads explicit dates, and puts dates that have not come yet in last year", () => {
    expect(p("12月17日に何の話をしたっけ？")).toEqual({ from: "2026-12-17", to: "2026-12-17" });
    expect(p("１２月１６日の件")).toEqual({ from: "2026-12-16", to: "2026-12-16" });
    expect(p("12月25日の予定、去年はどうした")).toEqual({ from: "2025-12-25", to: "2025-12-25" });
    expect(p("2026/11/3 に決めたこと")).toEqual({ from: "2026-11-03", to: "2026-11-03" });
    expect(p("2月30日")).toBeUndefined();
  });

  it("reads relative days, weeks, months and years", () => {
    expect(p("昨日の話の続き")).toEqual({ from: "2026-12-17", to: "2026-12-17" });
    expect(p("おととい頼んだやつ")).toEqual({ from: "2026-12-16", to: "2026-12-16" });
    expect(p("先週何してたっけ")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(p("今週決めたこと")).toEqual({ from: "2026-12-14", to: "2026-12-18" });
    expect(p("先月の経理の話")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(p("去年の旅行")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(p("11月に話したこと")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(p("2024年11月に話した旅行の件")).toEqual({ from: "2024-11-01", to: "2024-11-30" });
    expect(p("2024年の旅行")).toEqual({ from: "2024-01-01", to: "2024-12-31" });
    expect(p("一昨年の旅行")).toEqual({ from: "2024-01-01", to: "2024-12-31" });
  });

  it("leaves vague or unrelated words alone", () => {
    expect(p("この前の件")).toBeUndefined();
    expect(p("今日は寒いね")).toBeUndefined();
    expect(p("3月決算の会社")).toBeUndefined();
    expect(p("おはよう")).toBeUndefined();
  });

  it("tells questions about the past from requests that only mention a date", () => {
    for (const t of ["先週何を話したっけ", "昨日決めた経理の担当", "12月3日の件", "おととい頼んだやつ", "去年行った温泉"]) expect(asksAboutPast(t)).toBe(true);
    for (const t of ["12月25日にリマインドして", "昨日のニュースを要約して", "今週の天気は？", "今日は何をしたらいい？", "今日は何をしたい？"]) expect(asksAboutPast(t)).toBe(false);
  });
});
