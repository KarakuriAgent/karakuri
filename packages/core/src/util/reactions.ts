import type { ChatMessage } from "../domain/types.js";

/** 1 つの発言に付けられる数 */
const MAX_REACTIONS = 20;
const EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/** 絵文字 1 つなら、見た目のそろう形にして返す。ほかの文字なら undefined */
export function toEmoji(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  // ❤ のように、絵文字として出す印が省かれていることがある
  return EMOJI.test(s) ? s : EMOJI.test(`${s}\uFE0F`) ? `${s}\uFE0F` : undefined;
}

export const toReactions = (raw: unknown[]): string[] => [...new Set(raw.flatMap((r) => toEmoji(r) ?? []))].slice(0, MAX_REACTIONS);

/** リアクションを入れ替えた発言。空なら外す */
export function withReactions(m: ChatMessage, reactions: string[]): ChatMessage {
  const { reactions: _, ...meta } = m.meta;
  return { ...m, meta: { ...meta, ...(reactions.length ? { reactions } : {}) } };
}
