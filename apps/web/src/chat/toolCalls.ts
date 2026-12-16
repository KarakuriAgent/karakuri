// 道具の呼び出しと結果を 1 枚のカードにまとめる（純粋関数のみ）
import type { ChatMessage } from "../lib/api";
import type { ToolActivity } from "./useRunView";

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
}

const fromResult = (r: ToolResultPart): Pick<ToolCallView, "status" | "content" | "fullOutputId"> => ({
  status: r.isError ? "error" : "done",
  content: r.content,
  fullOutputId: r.fullOutputId,
});

/**
 * メッセージの ID → そこに出すカード。
 * callId は応答ごとに使い回すサーバーがあるので、結果は、それより前で一番近い同じ callId の呼び出しに付ける。
 * 呼び出しが読み込まれていない結果は、結果のメッセージの側に出す。
 */
export function toolCallViews(messages: ChatMessage[], live: ToolActivity[], running: boolean): Map<string, ToolCallView[]> {
  const out = new Map<string, ToolCallView[]>();
  const open = new Map<string, ToolCallView>();
  let last: ChatMessage | undefined;
  for (const m of messages) {
    if (m.role === "user") last = undefined;
    if (m.role === "assistant") {
      last = m;
      const calls = m.parts.flatMap((p): ToolCallView[] => (p.type === "toolCall" ? [{ callId: p.callId, name: p.name, args: p.args, status: "missing" }] : []));
      if (calls.length) out.set(m.id, calls);
      for (const c of calls) open.set(c.callId, c);
    }
    if (m.role === "tool") {
      const orphans: ToolCallView[] = [];
      for (const p of m.parts) {
        if (p.type !== "toolResult") continue;
        const call = open.get(p.callId);
        if (call) {
          Object.assign(call, fromResult(p));
          open.delete(p.callId);
        } else orphans.push({ callId: p.callId, name: p.name, ...fromResult(p) });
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
    }
  }
  return out;
}

/** 閉じているときに出す、引数の要点（最初の文字列） */
export function argsSummary(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const v = Object.values(args).find((x): x is string => typeof x === "string" && !!x.trim());
  return v?.trim().split("\n")[0]!.slice(0, 200);
}
