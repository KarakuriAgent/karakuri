// 画面を見ているか。見ているものは、端末に通知しない
import type { Api } from "./api";
import type { PresencePort } from "./ports";

/** 開いたまま席を離れた画面を「見ている」としないための、操作からの時間 */
export const ACTIVE_MS = 2 * 60_000;

export interface Attention {
  isWatching(): boolean;
  /** 見たもの（実行・承認・質問の ID）を伝える。失敗しても、通知が届くだけ */
  reportSeen(ids: (string | undefined)[]): void;
}

export function createAttention(presence: PresencePort, api: Pick<Api, "notificationsSeen">): Attention {
  const isWatching = () => presence.visible() && Date.now() - presence.lastInputAt() < ACTIVE_MS;
  return {
    isWatching,
    reportSeen(ids) {
      const known = ids.filter((id) => id !== undefined).slice(0, 100);
      if (known.length && isWatching()) api.notificationsSeen(known).catch(() => {});
    },
  };
}
