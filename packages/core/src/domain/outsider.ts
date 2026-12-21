import type { MessageAuthor, RunOrigin } from "./types.js";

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

/**
 * 本人が直接話して始めたやりとりで、ほかの Bot から頼まれたものか（返信は含まない）。
 * 実行してよいかは本人の指示と同じに扱う。ただし本文は Bot が書いたものなので、本人の発言としては扱わない（ユーザーについての事実の根拠にしない）
 */
export function relayedFromUser(author: MessageAuthor | undefined, origin: MessageAuthor | undefined): boolean {
  return author?.type === "agent" && !author.reply && origin?.type === "user";
}

/** 連鎖のはじめの相手から、実行のきっかけの種類を決める */
export function runOrigin(root: MessageAuthor): RunOrigin {
  switch (root.type) {
    case "user":
      return "user";
    case "agent":
      return "bot";
    case "channel":
      return "channel";
    case "event":
      if (root.pluginId || root.instructionBy === "plugin") return "plugin";
      if (root.scheduleId && !root.providerId && !root.subscriptionId) return "schedule";
      return "event";
  }
}
