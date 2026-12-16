// 予定の時刻の計算（純粋関数のみ）。cron 式のライブラリを使うのは、このファイルだけ
import { Cron } from "croner";
import { invalid } from "../domain/errors.js";
import type { ScheduleWhen } from "../domain/types.js";
import { normalizeDue } from "./memory-dates.js";

export const MIN_GAP_MS = 5 * 60_000;
/** 間隔を確かめる回数。5 分ごとでも 1 日分になる */
const CHECKED_RUNS = 300;
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
/** 最後の回を探すとき、さかのぼる範囲。狭い方から試し、数える回数を抑える */
const LOOKBACK_MS = [HOUR_MS, DAY_MS, 40 * DAY_MS, 400 * DAY_MS, 9 * 366 * DAY_MS];

function open(expr: string, timezone: string): Cron {
  if (expr.trim().split(/\s+/).length !== 5) throw invalid("cron 式は「分 時 日 月 曜日」の 5 項目で書いてください。例：毎朝 7 時は 0 7 * * *");
  try {
    const c = new Cron(expr.trim(), { timezone, paused: true });
    c.nextRun(new Date()); // タイムゾーンの間違いは、ここで分かる
    return c;
  } catch (e) {
    throw invalid(`時刻の指定が正しくありません: ${expr}（${timezone}）。${((e as Error)?.message ?? "").slice(0, 200)}`);
  }
}

/** after より後の回 */
export function cronRuns(expr: string, timezone: string, after: Date, count: number): Date[] {
  return open(expr, timezone).nextRuns(count, after);
}

/** 登録してよいかを確かめる */
export function checkCron(expr: string, timezone: string, now: Date): void {
  const runs = cronRuns(expr, timezone, now, CHECKED_RUNS);
  if (!runs.length) throw invalid("この指定に当てはまる日時は来ません");
  if (runs.some((r, i) => i > 0 && r.getTime() - runs[i - 1]!.getTime() < MIN_GAP_MS)) throw invalid(`繰り返しの間隔は ${MIN_GAP_MS / 60_000} 分以上にしてください`);
}

/** from から now までの、最後の回（from を含む） */
export function lastCronRun(expr: string, timezone: string, from: Date, now: Date): Date {
  const c = open(expr, timezone);
  for (const back of LOOKBACK_MS) {
    const start = Math.max(from.getTime(), now.getTime() - back);
    let last: Date | undefined;
    for (let d = c.nextRun(new Date(start - 1)); d && d <= now; d = c.nextRun(d)) last = d;
    if (last) return last;
    if (start === from.getTime()) break;
  }
  return from;
}

/** 逃した回を、まだ動かす意味があるか。次の回までの間隔の半分まで */
export function worthRunning(expr: string, timezone: string, due: Date, now: Date): boolean {
  const next = cronRuns(expr, timezone, due, 1)[0];
  return !next || now.getTime() - due.getTime() <= (next.getTime() - due.getTime()) / 2;
}

/** 保存する形にそろえ、次の日時も返す。過去や、来ない日時なら例外 */
export function resolveWhen(when: ScheduleWhen, timezone: string, now: Date): { when: ScheduleWhen; nextRunAt: string } {
  if (when.type === "once") {
    const at = normalizeDue(when.at, timezone);
    if (!at || at.length === 10) throw invalid(`日時は 2026-12-18T09:00 のように、時刻まで指定してください: ${when.at}`);
    const t = new Date(at);
    if (t <= now) throw invalid(`もう過ぎた日時です: ${at}`);
    return { when: { type: "once", at }, nextRunAt: t.toISOString() };
  }
  const zone = when.timezone ?? timezone;
  checkCron(when.expr, zone, now);
  return { when: { type: "cron", expr: when.expr.trim().split(/\s+/).join(" "), ...(when.timezone ? { timezone: when.timezone } : {}) }, nextRunAt: cronRuns(when.expr, zone, now, 1)[0]!.toISOString() };
}

/**
 * スクリプトの標準出力から、Bot を起こすかを決める。
 * 空か、最後の行が {"wakeAgent": false} なら起こさない（hermes と同じ合図）
 */
export function readSignal(stdout: string): { wake: boolean; output: string } {
  const text = stdout.trimEnd();
  if (!text.trim()) return { wake: false, output: "" };
  const at = text.lastIndexOf("\n") + 1;
  try {
    const v = JSON.parse(text.slice(at)) as unknown;
    if (v && typeof v === "object" && "wakeAgent" in v) {
      if (v.wakeAgent === false) return { wake: false, output: text.slice(0, at).trimEnd() };
      if (v.wakeAgent === true && Object.keys(v).length === 1) return { wake: true, output: text.slice(0, at).trimEnd() };
    }
  } catch {
    // 普通の出力
  }
  return { wake: true, output: text };
}
