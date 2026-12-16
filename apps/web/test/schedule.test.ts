import { describe, expect, it } from "vitest";
import { fromForm, scheduleIdOf, toForm, whenLabel } from "../src/lib/schedule";

describe("schedule form", () => {
  it("shows common times as choices, and gives back the same time", () => {
    const cases: [string, string, string][] = [
      ["0 7 * * *", "daily", "毎日 7:00"],
      ["30 19 * * 1,3", "weekly", "毎週 月・水 19:30"],
      ["0 9 L * *", "monthly", "毎月 末日 9:00"],
      ["5 0 15 * *", "monthly", "毎月 15 日 0:05"],
      ["0 7 * * 1-5", "cron", "0 7 * * 1-5"],
      ["*/5 * * * *", "cron", "*/5 * * * *"],
      ["0 9 13 * 5", "cron", "0 9 13 * 5"],
    ];
    for (const [expr, kind, label] of cases) {
      const when = { type: "cron", expr } as const;
      expect(toForm(when).kind, expr).toBe(kind);
      expect(fromForm(toForm(when)), expr).toEqual(when);
      expect(whenLabel(when)).toBe(label);
    }
    expect(toForm({ type: "cron", expr: "0 7 * * 7" }).days).toEqual([0]);
    const zoned = { type: "cron", expr: "0 7 * * *", timezone: "Europe/Paris" } as const;
    expect(fromForm(toForm(zoned), zoned.timezone)).toEqual(zoned);
    expect(toForm({ type: "once", at: "2026-12-18T09:00+09:00" }).at).toBe("2026-12-18T09:00");
  });
  it("is not ready until a time is chosen", () => {
    expect(fromForm(toForm())).toBeUndefined();
    expect(fromForm({ ...toForm(), kind: "weekly", days: [] })).toBeUndefined();
    expect(fromForm({ ...toForm(), kind: "daily", time: "" })).toBeUndefined();
  });
  it("finds the schedule in what the tool returned", () => {
    expect(scheduleIdOf("登録しました。\n- sch_0a1b「朝」：次は…")).toBe("sch_0a1b");
    expect(scheduleIdOf("登録していません")).toBeUndefined();
  });
});
