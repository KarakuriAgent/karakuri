// 道具のログインの結果。Web もアプリも、サーバーが戻り先に付ける ?login= で知る
import type { ToolProviderView } from "./api";

export const TOOL_LOGIN_FAILED: Record<string, string> = {
  denied: "許可されなかったので、ログインしていません",
  expired: "時間が空きすぎました。もう一度ログインしてください",
  failed: "ログインできませんでした。もう一度ログインしてください",
};

/** ?login= の値を、知らせる文にする */
export function toolLoginMessage(result: string): { text: string; kind: "success" | "error" } {
  if (result === "ok") return { text: "ログインしました", kind: "success" };
  return { text: TOOL_LOGIN_FAILED[result] ?? TOOL_LOGIN_FAILED.failed!, kind: "error" };
}

/** ?login= を受け取れなかったとき（ブラウザを閉じた）に、今の状態で決める */
export function toolLoginOutcome(after: Pick<ToolProviderView, "login"> | undefined): "ok" | "failed" {
  return after?.login?.state === "ok" ? "ok" : "failed";
}
