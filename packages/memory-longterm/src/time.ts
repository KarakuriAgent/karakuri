// 発言の中の日付や期間（「12月17日」「昨日」「先週」）を、コードで読み取る（docs/long-term-memory.md 4 章 ①）。
// 読み取れたら、その間のやりとりに絞って探す。あいまいな言い方（「この前」「最近」）は読まない
import { formatTimestamp } from "@karakuri/core";

export interface TimeRange {
  /** その地方時の日付（YYYY-MM-DD）。両端を含む */
  from: string;
  to: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** 地方時の日付を、日数だけずらす */
function shift(day: string, days: number): string {
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

const valid = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/**
 * 過去のことを聞いているか。日付があっても「12月25日にリマインドして」「昨日のニュースを要約して」のような
 * 頼みごとでは、その日のやりとりを添えない
 */
export function asksAboutPast(text: string): boolean {
  return /(話|言っ|決め|頼ん|聞い|やっ|行っ|会っ|した(?![らい])|してた|だっけ|あった|どうなった|何だった|の件)/.test(text.normalize("NFKC"));
}

export function parseTimeRange(text: string, now: Date, timezone: string): TimeRange | undefined {
  const today = formatTimestamp(now.toISOString(), timezone).slice(0, 10);
  const [ty, tm] = today.split("-").map(Number) as [number, number, number];
  const s = text.normalize("NFKC");

  let m = /(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?/.exec(s);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (valid(y, mo, d)) return { from: ymd(y, mo, d), to: ymd(y, mo, d) };
  }
  m = /(\d{4})年(\d{1,2})月(?!\d*日)/.exec(s);
  if (m) {
    const [y, mo] = [Number(m[1]), Number(m[2])];
    if (mo >= 1 && mo <= 12) return { from: ymd(y, mo, 1), to: shift(mo === 12 ? ymd(y + 1, 1, 1) : ymd(y, mo + 1, 1), -1) };
  }
  m = /(\d{4})年(?!\d*月)/.exec(s);
  if (m && Number(m[1]) <= ty) return { from: ymd(Number(m[1]), 1, 1), to: ymd(Number(m[1]), 12, 31) };
  m = /(\d{1,2})月(\d{1,2})日/.exec(s);
  if (m) {
    const [mo, d] = [Number(m[1]), Number(m[2])];
    // 今年のその日がまだ来ていなければ、去年のこと
    let y = ty;
    if (valid(y, mo, d) && ymd(y, mo, d) > today) y--;
    if (valid(y, mo, d)) return { from: ymd(y, mo, d), to: ymd(y, mo, d) };
  }
  if (/一昨日|おととい/.test(s)) return { from: shift(today, -2), to: shift(today, -2) };
  if (/昨日|きのう/.test(s)) return { from: shift(today, -1), to: shift(today, -1) };
  if (/今日|きょう/.test(s) && /(話|した|やった|決め|頼ん|聞い)/.test(s)) return { from: today, to: today };
  // 週は月曜から日曜
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = shift(today, -dow);
  if (/先週/.test(s)) return { from: shift(monday, -7), to: shift(monday, -1) };
  if (/今週/.test(s)) return { from: monday, to: today };
  if (/先月/.test(s)) {
    const [y, mo] = tm === 1 ? [ty - 1, 12] : [ty, tm - 1];
    return { from: ymd(y, mo, 1), to: shift(ymd(ty, tm, 1), -1) };
  }
  if (/今月/.test(s)) return { from: ymd(ty, tm, 1), to: today };
  if (/一昨年|おととし/.test(s)) return { from: ymd(ty - 2, 1, 1), to: ymd(ty - 2, 12, 31) };
  if (/去年|昨年/.test(s)) return { from: ymd(ty - 1, 1, 1), to: ymd(ty - 1, 12, 31) };
  m = /(\d{1,2})月(?!\d*日)/.exec(s);
  if (m && /(話|した|やった|決め|頼ん|聞い|あった)/.test(s)) {
    const mo = Number(m[1]);
    if (mo >= 1 && mo <= 12) {
      const y = mo > tm ? ty - 1 : ty;
      return { from: ymd(y, mo, 1), to: shift(mo === 12 ? ymd(y + 1, 1, 1) : ymd(y, mo + 1, 1), -1) };
    }
  }
  return undefined;
}
