// 予定の入力欄と、保存する形の変換（純粋関数のみ）
import type { Schedule, ScheduleRunView } from "./api";

export type WhenKind = "once" | "daily" | "weekly" | "monthly" | "cron";
export interface WhenForm {
  kind: WhenKind;
  /** datetime-local の形 */
  at: string;
  time: string;
  /** 0 が日曜 */
  days: number[];
  /** 1〜31 か、月末の L */
  day: string;
  expr: string;
}

const DAYS = "日月火水木金土";
export const dayNames = [...DAYS];
const pad = (n: string | number) => String(n).padStart(2, "0");
const base: WhenForm = { kind: "once", at: "", time: "07:00", days: [1], day: "1", expr: "0 7 * * *" };

/** 画面で選べる形に直せない式は、そのまま cron として出す */
export function toForm(when?: Schedule["when"]): WhenForm {
  if (!when) return { ...base };
  if (when.type === "once") return { ...base, at: when.at.slice(0, 16) };
  const form: WhenForm = { ...base, kind: "cron", expr: when.expr };
  const m = /^(\d{1,2}) (\d{1,2}) (\*|L|\d{1,2}) \* (\*|[0-7](?:,[0-7])*)$/.exec(when.expr);
  if (!m || when.timezone) return form;
  const [, min, hour, day, week] = m as unknown as string[];
  const time = `${pad(hour!)}:${pad(min!)}`;
  if (day === "*" && week === "*") return { ...form, kind: "daily", time };
  if (day === "*") return { ...form, kind: "weekly", time, days: [...new Set(week!.split(",").map((d) => Number(d) % 7))].sort() };
  return week === "*" ? { ...form, kind: "monthly", time, day: day! } : form;
}

/** 足りなければ undefined */
export function fromForm(f: WhenForm, timezone?: string): Schedule["when"] | undefined {
  if (f.kind === "once") return f.at ? { type: "once", at: f.at } : undefined;
  if (f.kind === "cron") return f.expr.trim() ? { type: "cron", expr: f.expr.trim(), ...(timezone ? { timezone } : {}) } : undefined;
  const [hour, min] = f.time.split(":").map(Number);
  if (hour === undefined || min === undefined || Number.isNaN(hour + min)) return undefined;
  if (f.kind === "weekly" && !f.days.length) return undefined;
  const day = f.kind === "monthly" ? f.day : "*";
  const week = f.kind === "weekly" ? [...f.days].sort().join(",") : "*";
  return { type: "cron", expr: `${min} ${hour} ${day} * ${week}` };
}

export function whenLabel(when: Schedule["when"]): string {
  if (when.type === "once") return "1 回だけ";
  const f = toForm(when);
  const time = f.time.replace(/^0/, "");
  if (f.kind === "daily") return `毎日 ${time}`;
  if (f.kind === "weekly") return `毎週 ${f.days.map((d) => DAYS[d]).join("・")} ${time}`;
  if (f.kind === "monthly") return `毎月 ${f.day === "L" ? "末日" : `${f.day} 日`} ${time}`;
  return `${when.expr}${when.timezone ? `（${when.timezone}）` : ""}`;
}

/** 実行の記録を 1 行で */
export function runLabel(r: ScheduleRunView): { text: string; tone: "green" | "blue" | "amber" | "red" | "zinc" } {
  const times = r.times ? `（続けて ${r.times} 回）` : "";
  switch (r.status) {
    case "script":
      return { text: "スクリプトを実行中", tone: "blue" };
    case "quiet":
      return { text: `起動なし・知らせることなし${times}`, tone: "zinc" };
    case "skipped":
      return { text: `見送り${times}`, tone: "amber" };
    case "failed":
      return { text: "スクリプトの失敗", tone: "red" };
    default:
      if (r.outcome?.status === "failed") return { text: "失敗", tone: "red" };
      if (r.outcome?.status === "running") return { text: "Bot が実行中", tone: "blue" };
      if (r.outcome?.silent) return { text: "完了・知らせることなし", tone: "zinc" };
      return r.outcome?.status === "done" ? { text: "完了", tone: "green" } : { text: "順番待ち", tone: "blue" };
  }
}

/** save_schedule の結果から、予定の ID を取り出す */
export const scheduleIdOf = (result: string) => /^- (sch_[0-9a-zA-Z]+)「/m.exec(result)?.[1];
