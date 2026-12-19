import type { ChatMessage } from "./api";

/** 前の発言から間が空いたときに出す日時。今日なら時刻だけ（30 分より短い間は出さない） */
export function timeLabel(m: Pick<ChatMessage, "createdAt" | "meta">, prev?: Pick<ChatMessage, "createdAt">, now = new Date()): string | undefined {
  if (m.meta.call) return undefined;
  const at = new Date(m.createdAt);
  if (prev && at.getTime() - Date.parse(prev.createdAt) < 30 * 60_000) return undefined;
  // toLocaleTimeString("ja-JP") と同じ形。端末の Intl に頼らない
  const time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.getFullYear() === now.getFullYear() ? "" : `${at.getFullYear()}年`}${at.getMonth() + 1}月${at.getDate()}日 ${time}`;
}
