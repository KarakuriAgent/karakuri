// 記憶に書く日時。相対的な言い方を、発言が届いた日を基準に具体的な日付へ直す（純粋関数のみ）
import { formatTimestamp, weekday } from "./message-format.js";

const DAY = 24 * 3600_000;
const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:\d{2})?)?/;

/** UTC の 0 時で日付だけを表す。タイムゾーンに左右されずに日数を計算するため */
const toDay = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const ymd = (day: number) => new Date(day).toISOString().slice(0, 10);
const withWeekday = (day: number) => {
  const s = ymd(day);
  return `${s}（${weekday(Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10)))}）`;
};
const localDay = (iso: string, timezone: string) => toDay(formatTimestamp(iso, timezone).slice(0, 10));
/** 2026-12-17T10:00+09:00 */
const toLocal = (ms: number, timezone: string) => {
  const s = formatTimestamp(new Date(ms).toISOString(), timezone);
  return s.slice(0, 16) + s.slice(19, 25);
};

/**
 * 日付だけなら YYYY-MM-DD、時刻があれば時差つきの YYYY-MM-DDTHH:mm+09:00 にそろえる。
 * 時差が書かれていなければ timezone の時刻とみなす。実在しない日時なら undefined
 */
export function normalizeDue(s: string, timezone: string): string | undefined {
  const m = DUE_RE.exec(s.trim());
  if (!m) return undefined;
  const [, y, mo, d, h, mi, offset] = m;
  const date = `${y}-${mo}-${d}`;
  const day = toDay(date);
  if (Number.isNaN(day) || ymd(day) !== date) return undefined;
  if (h === undefined) return date;
  if (Number(h) > 23 || Number(mi) > 59) return undefined;
  if (offset) {
    const ms = Date.parse(`${date}T${h}:${mi}:00${offset}`);
    return Number.isNaN(ms) ? undefined : toLocal(ms, timezone);
  }
  // 時差は日時によって変わる（夏時間）ので、求めた時差で計算し直す
  const wall = Date.parse(`${date}T${h}:${mi}:00Z`);
  let ms = wall;
  for (let i = 0; i < 2; i++) ms = Date.parse(`${date}T${h}:${mi}:00${toLocal(ms, timezone).slice(16)}`);
  return toLocal(ms, timezone);
}

/** JST、EST など。略称がなければ GMT+8 の形 */
export function zoneLabel(timezone: string, at: Date): string {
  if (timezone === "Asia/Tokyo" || timezone === "Japan") return "JST";
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? timezone;
}

/** 2026-12-17（木）10:00 JST。曜日はモデルに計算させず、ここで付ける */
export function renderDue(due: string, timezone: string): string {
  const s = normalizeDue(due, timezone);
  if (!s) return due;
  const time = s.slice(11, 16);
  const at = new Date(time ? s : `${s}T12:00:00Z`);
  return `${withWeekday(toDay(s.slice(0, 10)))}${time ? `${time} ` : ""}${zoneLabel(timezone, at)}`;
}

const DAYS: Record<string, number> = { 一昨日: -2, おととい: -2, 昨日: -1, きのう: -1, 今日: 0, 本日: 0, 明日: 1, あした: 1, 明後日: 2, あさって: 2, 明々後日: 3, しあさって: 3 };
const TIMES: Record<string, [number, string]> = { 今朝: [0, "の朝"], 今夜: [0, "の夜"], 今晩: [0, "の夜"], 明朝: [1, "の朝"], 明晩: [1, "の夜"], 昨夜: [-1, "の夜"], 昨晩: [-1, "の夜"] };
const SHIFT: Record<string, number> = { 先: -1, 今: 0, 来: 1, 再来: 2 };
const alt = (o: object) => Object.keys(o).sort((a, b) => b.length - a.length).join("|");

/** 「毎週水曜」や「12/23（水曜）」は、相対的な言い方ではないので除く */
const RELATIVE_RE = new RegExp(
  [
    `(?<day>${alt(DAYS)})(?![香子])`,
    `(?<time>${alt(TIMES)})`,
    `(?<n>\\d{1,3})(?<unit>日|週間)後`,
    `(?<![毎隔]週の?|[（(\\d日]\\s*)(?:(?<wk>再来|先|今|来)週の?|(?<next>次の|今度の))?(?<wd>[月火水木金土日])曜日?(?!大工)`,
    `(?<end>再来週|先週|今週|来週)?の?週末`,
    `(?<![毎隔])(?<w>再来|先|今|来)週(?!間)`,
    `(?<m>再来|先|今|来)月`,
    `(?<y>再来|昨|去|今|来)年`,
  ].join("|"),
  "gu",
);

/** その言い方を含む発言が届いた日時を返す。なければ undefined */
export type FindBase = (phrase: string) => string | undefined;

/** text の「明日」「来週水曜」などを具体的な日付にする。due があれば、曜日の解釈はそれに合わせる */
export function resolveRelativeDates(text: string, p: { base: FindBase; now: string; timezone: string; due?: string }): string {
  return text.replace(RELATIVE_RE, (phrase: string, ...rest: unknown[]) => {
    const g = rest.at(-1) as Record<string, string | undefined>;
    const today = localDay(p.base(phrase) ?? p.now, p.timezone);
    const dow = (new Date(today).getUTCDay() + 6) % 7; // 月曜始まり
    const monday = today - dow * DAY;
    if (g.day) return withWeekday(today + DAYS[g.day]! * DAY);
    if (g.time) return withWeekday(today + TIMES[g.time]![0] * DAY) + TIMES[g.time]![1];
    if (g.n) return withWeekday(today + Number(g.n) * (g.unit === "日" ? 1 : 7) * DAY);
    if (g.wd) {
      const target = "月火水木金土日".indexOf(g.wd);
      const due = p.due ? toDay(p.due.slice(0, 10)) : undefined;
      if (due !== undefined && (new Date(due).getUTCDay() + 6) % 7 === target) return withWeekday(due);
      if (g.wk) return withWeekday(monday + (SHIFT[g.wk]! * 7 + target) * DAY);
      const ahead = (target - dow + 7) % 7;
      return withWeekday(today + (ahead || (g.next ? 7 : 0)) * DAY);
    }
    if (phrase.endsWith("週末")) return `${withWeekday(monday + (SHIFT[g.end?.slice(0, -1) ?? "今"]! * 7 + 5) * DAY)}の週末`;
    if (g.w) return `${withWeekday(monday + SHIFT[g.w]! * 7 * DAY)}からの週`;
    const [year, month] = ymd(today).split("-").map(Number) as [number, number];
    if (g.m) {
      const n = year * 12 + month - 1 + SHIFT[g.m]!;
      return `${Math.floor(n / 12)}年${(n % 12) + 1}月`;
    }
    return `${year + (g.y === "昨" || g.y === "去" ? -1 : SHIFT[g.y!]!)}年`;
  });
}
