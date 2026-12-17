import type { MessageAuthor } from "./types.js";

/**
 * 本人以外が発端か。外部チャット窓口・プラグインのイベント（公開 Webhook など）・外のサーバーからの知らせは、
 * 中身を本人以外が書けるので、長期記憶を見せない。本人が決めた予定と、本人・Bot からの依頼は本人の側とみなす
 */
export function isOutsider(origin: MessageAuthor | undefined): boolean {
  if (!origin) return false;
  if (origin.type === "user" || origin.type === "agent") return false;
  if (origin.type === "channel") return true;
  return !(origin.scheduleId && !origin.pluginId && !origin.providerId && !origin.subscriptionId && origin.instructionBy !== "plugin");
}
