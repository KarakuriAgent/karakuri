// 道具のログインの結果。Web は戻り先の ?login=、アプリはブラウザから戻ったときの状態の差で決める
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

/** ブラウザから戻ったあとの状態で、結果を決める。理由までは分からないので、失敗は「failed」 */
export function toolLoginOutcome(after: Pick<ToolProviderView, "login"> | undefined): "ok" | "failed" {
  return after?.login?.state === "ok" ? "ok" : "failed";
}
