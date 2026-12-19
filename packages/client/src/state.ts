// 全体のイベントから、Bot・承認・質問の一覧を更新する（純粋関数のみ）
import type { BotView, ServerEvent, ToolApproval, ToolQuestion } from "./api";

export interface LiveState {
  bots: BotView[];
  /** 承認を待っている道具の呼び出し（すべての会話の分。古い順） */
  approvals: ToolApproval[];
  /** 道具の途中で、答えを待っている質問（すべての会話の分。古い順） */
  questions: ToolQuestion[];
}

/** 変わらなければ、同じものを返す */
export function applyEvent(s: LiveState, e: ServerEvent): LiveState {
  const ev = e.event;
  switch (ev.type) {
    case "bot.state":
      return { ...s, bots: s.bots.map((b) => (b.id === e.agentId ? { ...b, state: ev.state } : b)) };
    case "approval.requested":
      return { ...s, approvals: [...s.approvals.filter((a) => a.id !== ev.approval.id), ev.approval] };
    case "approval.updated":
      return { ...s, approvals: s.approvals.map((a) => (a.id === ev.approval.id ? ev.approval : a)) };
    case "approval.resolved":
      return { ...s, approvals: s.approvals.filter((a) => a.id !== ev.approval.id) };
    case "question.asked":
      return { ...s, questions: [...s.questions.filter((q) => q.id !== ev.question.id), ev.question] };
    case "question.resolved":
      return { ...s, questions: s.questions.filter((q) => q.id !== ev.questionId) };
    case "run.completed":
    case "run.failed": {
      const approvals = s.approvals.some((a) => a.runId === ev.runId) ? s.approvals.filter((a) => a.runId !== ev.runId) : s.approvals;
      const questions = s.questions.some((q) => q.runId === ev.runId) ? s.questions.filter((q) => q.runId !== ev.runId) : s.questions;
      return approvals === s.approvals && questions === s.questions ? s : { ...s, approvals, questions };
    }
    default:
      return s;
  }
}
