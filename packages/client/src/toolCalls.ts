// 道具の呼び出しと結果を 1 枚のカードにまとめる（純粋関数のみ）
import type { ChatMessage, QuestionField, ToolApproval, ToolQuestion } from "./api";
import type { ToolActivity } from "./run";
import { timeLabel } from "./time";

type Part = ChatMessage["parts"][number];
export type ToolResultPart = Extract<Part, { type: "toolResult" }>;

export interface ToolCallView {
  callId: string;
  name: string;
  args?: unknown;
  /** missing: 実行が終わっているのに結果がない（中断・サーバーの再起動） */
  status: "running" | "done" | "error" | "missing";
  content?: Part[];
  fullOutputId?: string;
  /** サーバーが用意した画面 */
  appId?: string;
  /** 部品で描く結果（押す部品は出さない） */
  ui?: ToolResultPart["ui"];
  /** 道具が作ったファイル（生成した画像など） */
  files?: ToolResultPart["files"];
  /** 承認や禁止の印 */
  approval?: ToolResultPart["approval"];
  /** 途中でユーザーに聞いたこと */
  asked?: ToolResultPart["asked"];
  /** ユーザーの承認を待っている */
  pending?: ToolApproval;
  /** 途中の質問に、ユーザーの答えを待っている */
  question?: ToolQuestion;
}

/** 選択肢を出す道具（tools-basic） */
const ASK_CHOICE = "ask_choice";
/** リアクションを付ける道具（tools-basic） */
const REACT = "react";

const fromResult = (r: ToolResultPart): Pick<ToolCallView, "status" | "content" | "fullOutputId" | "appId" | "ui" | "files" | "approval" | "asked"> => ({
  status: r.isError ? "error" : "done",
  content: r.content,
  fullOutputId: r.fullOutputId,
  appId: r.appId,
  ui: r.ui,
  files: r.files,
  approval: r.approval,
  asked: r.asked,
});

/**
 * メッセージの ID → そこに出すカード。
 * callId は応答ごとに使い回すサーバーがあるので、結果は、それより前で一番近い同じ callId の呼び出しに付ける。
 * 呼び出しが読み込まれていない結果は、結果のメッセージの側に出す。
 */
export function toolCallViews(messages: ChatMessage[], live: ToolActivity[], running: boolean, approvals: ToolApproval[] = [], questions: ToolQuestion[] = []): Map<string, ToolCallView[]> {
  const out = new Map<string, ToolCallView[]>();
  const open = new Map<string, ToolCallView>();
  let last: ChatMessage | undefined;
  for (const m of messages) {
    if (m.role === "user") last = undefined;
    if (m.role === "assistant") {
      last = m;
      // 選択肢を出した呼び出しは、選択肢のカードだけで足りる
      const calls = m.parts.flatMap((p): ToolCallView[] => (p.type === "toolCall" && !(m.meta.card && p.name === ASK_CHOICE) ? [{ callId: p.callId, name: p.name, args: p.args, status: "missing" }] : []));
      if (calls.length) out.set(m.id, calls);
      for (const c of calls) open.set(c.callId, c);
    }
    if (m.role === "tool") {
      const asked = last?.meta.card && last.parts;
      const orphans: ToolCallView[] = [];
      for (const p of m.parts) {
        if (p.type !== "toolResult") continue;
        const call = open.get(p.callId);
        if (call) {
          Object.assign(call, fromResult(p));
          open.delete(p.callId);
        } else if (!asked || !asked.some((x) => x.type === "toolCall" && x.callId === p.callId && x.name === ASK_CHOICE)) orphans.push({ callId: p.callId, name: p.name, ...fromResult(p) });
      }
      if (orphans.length) out.set(m.id, orphans);
    }
  }
  // 実行中の様子は、最後の応答にだけ付ける
  const stop = last?.meta.stopReason;
  if (running && last && stop !== "aborted" && stop !== "error") {
    for (const c of out.get(last.id) ?? []) {
      if (c.status !== "missing") continue;
      const a = live.find((x) => x.callId === c.callId);
      c.status = !a?.done ? "running" : a.isError ? "error" : "done";
      c.content = a?.content;
      c.approval = a?.approval;
      c.asked = a?.asked;
      if (c.status !== "running") continue;
      const mine = (x: ToolApproval | ToolQuestion) => x.callId === c.callId && x.sessionId === last!.sessionId;
      c.pending = approvals.find(mine);
      c.question = questions.find(mine);
    }
  }
  // 付いたリアクションは発言に出るので、カードは要らない
  for (const [id, calls] of out) {
    const shown = calls.filter((c) => c.name !== REACT || c.status === "error" || c.status === "missing" || c.pending);
    if (shown.length) out.set(id, shown);
    else out.delete(id);
  }
  return out;
}

/** 閉じているときに出す、引数の要点（最初の文字列） */
export function argsSummary(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const v = Object.values(args).find((x): x is string => typeof x === "string" && !!x.trim());
  return v && reveal(v.trim().split("\n")[0]!.slice(0, 200));
}

/** 文字の向きを変えるものや見えない文字は、見た目を偽れるので \\u202e の形で出す */
export const reveal = (s: string) =>
  s.replace(/[\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** コマンドの実行なら、コマンドとそれ以外の引数に分ける。読みやすくするだけで、何も省かない */
export function commandOf(name: string, args: unknown): { command: string; cwd?: string; rest: Record<string, unknown> } | undefined {
  if (name !== "run_command" || !args || typeof args !== "object") return undefined;
  const { command, cwd, ...rest } = args as Record<string, unknown>;
  if (typeof command !== "string" || (cwd !== undefined && typeof cwd !== "string")) return undefined;
  const raw = (s: string) => reveal(s).replace(/[\u0000-\u0008\u000b-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return { command: raw(command), ...(cwd ? { cwd: raw(cwd) } : {}), rest };
}

/** 手順書を読むときの、スキルと付属のファイルの名前 */
export function skillOf(name: string, args: unknown): string | undefined {
  if (name !== "read_skill" || !args || typeof args !== "object") return undefined;
  const { name: skill, file } = args as Record<string, unknown>;
  return typeof skill === "string" ? reveal([skill, ...(typeof file === "string" && file ? [file] : [])].join(" / ").slice(0, 200)) : undefined;
}

/** 引数の全体 */
export const showArgs = (args: unknown) => reveal(JSON.stringify(args, null, 2) ?? "");

/** 質問の文を、**太字** で区切る。サーバーが書いた文なので、ほかの書式（リンクや画像）は文字のまま見せる */
export function boldParts(message: string): { text: string; bold: boolean }[] {
  return reveal(message)
    .split(/\*\*(?=\S)([^\n]*?\S)\*\*/)
    .map((text, i) => ({ text, bold: i % 2 === 1 }))
    .filter((x) => x.text);
}

const MAX_QUICK = 6;
/** 1 つ選ぶだけの質問。選択肢をそのままボタンにして、押したら答えになる */
export function quickChoice(r: ToolQuestion["request"]): Extract<QuestionField, { type: "select" }> | undefined {
  const f = r.type === "form" && r.fields.length === 1 ? r.fields[0]! : undefined;
  return f?.type === "select" && f.required && f.options.length > 0 && f.options.length <= MAX_QUICK ? f : undefined;
}

type Asked = NonNullable<ToolCallView["asked"]>[number];
const ASKED: Record<Asked["result"], string> = { answered: "回答済み", declined: "答えず", expired: "期限切れ", cancelled: "取り消し" };

/** 途中の質問の記録を、カードに出す文にする。質問はサーバーが書いたものなので、見えない文字も見せる */
export function askedView(q: Asked): { title: string; result: string; /** 聞いた時刻と、決まった時刻 */ when: string; message?: string; answers: string[] } {
  const at = (createdAt: string) => timeLabel({ createdAt, meta: {} });
  return {
    when: [q.askedAt, ...(q.endedAt ? [q.endedAt] : [])].map(at).join(" → "),
    title: q.type === "model" ? `「${q.from}」が、この Bot の AI モデルを使ってよいか確認しました` : `「${q.from}」からの質問`,
    result: q.type === "model" && q.result === "answered" ? "許可済み" : ASKED[q.result],
    ...(q.message ? { message: boldParts(q.message).map((x) => x.text).join("") } : {}),
    answers: [...(q.host ? [`ページ：${reveal(q.host)}`] : []), ...(q.answers ?? []).map((a) => `${reveal(a.label)}：${a.value === undefined ? "入力あり（内容は残していません）" : reveal(a.value)}`)],
  };
}
