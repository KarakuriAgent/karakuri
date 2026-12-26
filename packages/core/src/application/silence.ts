// 自動の知らせで動いた Bot が、伝えることがないときに黙って終えるための合図
import type { SilenceGuide } from "../domain/types.js";

export const SILENT = "[SILENT]";

/** モデルが強調やコードの記号で囲むことがある */
const MARKS = /^[\s`*]+/;

/** 返事の全体が合図か。文の中に出てきただけなら、普通の返事 */
export const isSilentReply = (text: string): boolean => text.replace(MARKS, "").replace(/[\s`*.。]+$/, "").toUpperCase() === SILENT;

/** 書きかけの返事が、まだ合図になりうるか */
export const maybeSilent = (text: string): boolean => {
  const t = text.replace(MARKS, "").toUpperCase();
  return SILENT.startsWith(t) || isSilentReply(t);
};

/** 知らせの末尾に添える文。同じデータからは同じ文字列を作る */
export function silenceText({ reportTo }: SilenceGuide): string {
  return [
    "この知らせで動いたときの決まり：",
    ...(reportTo
      ? [`- 作業の結果（変更したことや、ユーザーに知らせること）は、必ず「${reportTo.name}」（id: ${reportTo.id}）に message_agent で報告する（expects_reply は false）。変更も知らせることもなければ、報告しない`]
      : []),
    `- ${reportTo ? "報告を終えたとき、または" : ""}ユーザーに知らせることがないときは、最後に ${SILENT} とだけ返す。ユーザーには表示も通知もされない`,
    "- 失敗したことや、ユーザーの確認が要ることは、黙らずに書く",
  ].join("\n");
}
