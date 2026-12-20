// 前に読んだ応答の写し（ports の CachePort）に置くもの。形を変えたら VERSION を上げ、古い写しを読まないようにする
import type { ChatMessage } from "./api";

const VERSION = 1;

export const cacheKeys = {
  /** 開いた直後に要る一式（AppProvider） */
  app: `v${VERSION}:app`,
  /** 会話の履歴 */
  chat: (sessionId: string) => `v${VERSION}:chat:${sessionId}`,
  /** Bot の会話の、最後のページ */
  bot: (botId: string) => `v${VERSION}:bot:${botId}`,
};

/** 一つの会話で写しに残す、新しい方からの件数 */
export const CACHED_MESSAGES = 100;

/** 写しに残すメッセージ。送信中の仮のもの（local-）は除き、新しい方から残す */
export function cacheableMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((m) => !m.id.startsWith("local-")).slice(-CACHED_MESSAGES);
}

/** 写しを書くまで待つ時間。続けて変わるときに、毎回は書かない */
export const CACHE_WRITE_DELAY = 800;
