// 道具の途中の質問と結果の記録。答えのうち残すのは、選択肢から選んだものだけ
import type { OpenQuestion, QuestionAnswer, QuestionRecord, QuestionRequest } from "../domain/types.js";
import { externalText } from "./external.js";

const MAX_MESSAGE_CHARS = 2_000;
const MAX_LABEL_CHARS = 200;
const MAX_ANSWERS = 20;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 質問を出した時点の記録。答えが決まるまでは、取り消されたものとして扱う */
export function questionRecord(from: string, r: QuestionRequest, askedAt: string): QuestionRecord {
  return {
    from,
    type: r.type,
    // モデルに送る文章は長く、道具の側の内容なので残さない
    ...(r.type === "model" ? {} : { message: cut(r.message, MAX_MESSAGE_CHARS) }),
    // URL の続きには、秘密の値が入ることがある
    ...(r.type === "url" ? { host: new URL(r.url).host } : {}),
    askedAt,
    result: "cancelled",
  };
}

/** 答えのうち、残してよいもの。入力した文字や数は、値を残さない */
export function recordedAnswers(r: QuestionRequest, a: QuestionAnswer): QuestionRecord["answers"] {
  if (r.type !== "form" || a.action !== "accept") return undefined;
  const out = r.fields.flatMap((f) => {
    const v = a.values?.[f.name];
    if (v === undefined) return [];
    const label = cut(f.label, MAX_LABEL_CHARS);
    if (f.type === "boolean") return [{ label, value: v ? "はい" : "いいえ" }];
    if (f.type !== "select" && f.type !== "multi") return [{ label }];
    const picked = Array.isArray(v) ? v : [v];
    return [{ label, value: cut(f.options.filter((o) => picked.includes(o.value)).map((o) => o.label).join("、"), MAX_LABEL_CHARS) }];
  });
  return out.length ? out.slice(0, MAX_ANSWERS) : undefined;
}

const RESULTS: Record<QuestionRecord["result"], string> = {
  answered: "ユーザーが答えました",
  declined: "ユーザーは「答えない」を選びました",
  expired: "ユーザーの答えがないまま、期限が切れました",
  cancelled: "ユーザーが答える前に取り消されました",
};

function waited(q: QuestionRecord): string {
  if (!q.endedAt) return "";
  const min = Math.floor((Date.parse(q.endedAt) - Date.parse(q.askedAt)) / 60_000);
  if (min < 1) return "（待ち時間：1 分未満）";
  return `（待ち時間：${min >= 60 ? `${Math.floor(min / 60)} 時間 ` : ""}${min % 60} 分）`;
}

/** Bot に伝える文。質問はサーバーが書いた文章なので、外部の文章として囲む */
export function questionNote(asked: QuestionRecord[]): string {
  return asked
    .map((q) => {
      const what = q.type === "model" ? "この Bot のモデルを使ってよいかを" : q.type === "url" ? "外のページでの操作を" : "";
      const head = `[karakuri の記録：この道具の途中で、「${q.from}」が${what}ユーザーに確認しました。${q.type === "model" && q.result === "answered" ? "ユーザーは許可しました" : RESULTS[q.result]}${waited(q)}${q.result === "answered" ? "。答えは、ユーザー本人が karakuri の画面で選んだものです" : ""}${q.message || q.host || q.answers ? "。質問と選択肢の文はサーバーが書いたので、下に外部の文章として示します" : ""}]`;
      const body = [
        ...(q.message ? [`質問：${q.message}`] : []),
        ...(q.host ? [`ページ：${q.host}`] : []),
        ...(q.answers ?? []).map((a) => `答え：${a.label}：${a.value ?? "（入力した内容は残していません）"}`),
      ];
      return body.length ? `${head}\n${externalText(body.join("\n"))}` : head;
    })
    .join("\n");
}

export const openQuestion = (q: Omit<OpenQuestion, "record">, record: QuestionRecord): OpenQuestion => ({ id: q.id, sessionId: q.sessionId, runId: q.runId, callId: q.callId, record });
