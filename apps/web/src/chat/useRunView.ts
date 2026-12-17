import { useCallback, useState } from "react";
import type { ChatMessage, RunEvent } from "../lib/api";
import { reportSeen } from "../lib/attention";

export interface Draft {
  id: string;
  text: string;
  thinking: string;
}

export interface ToolActivity {
  callId: string;
  name: string;
  done: boolean;
  isError?: boolean;
  /** 途中経過か結果 */
  content?: ChatMessage["parts"];
  approval?: Extract<RunEvent, { type: "tool.completed" }>["approval"];
}

/** 会話と、実行中の様子。チャットと Bot で共通 */
export function useRunView() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tools, setTools] = useState<ToolActivity[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** イベントを画面に反映する。ended が false なら、終わる前に接続が切れている */
  const consume = useCallback(async (events: AsyncGenerator<RunEvent>, optimisticId?: string, onEvent?: (e: RunEvent) => void) => {
    let started = false;
    let ended = false;
    let failure: Error | undefined;
    try {
      for await (const e of events) {
        onEvent?.(e);
        if (e.type === "run.completed" || e.type === "run.failed") reportSeen([e.runId]);
        switch (e.type) {
          case "run.started":
            started = true;
            setRunId(e.runId);
            setTools([]); // 繋ぎ直すと最初から流れてくる
            setMessages((m) => {
              const rest = optimisticId ? m.filter((x) => x.id !== optimisticId) : m;
              return rest.some((x) => x.id === e.userMessage.id) ? rest : [...rest, e.userMessage];
            });
            break;
          case "message.injected":
            setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
            break;
          case "message.started":
            setDraft({ id: e.messageId, text: "", thinking: "" });
            setTools([]); // 前の応答の道具は、もう終わっている
            break;
          case "text.delta":
            setDraft((d) => (d ? { ...d, text: d.text + e.delta } : { id: e.messageId, text: e.delta, thinking: "" }));
            break;
          case "thinking.delta":
            setDraft((d) => (d ? { ...d, thinking: d.thinking + e.delta } : { id: e.messageId, text: "", thinking: e.delta }));
            break;
          case "tool.started":
            setTools((t) => [...t, { callId: e.callId, name: e.name, done: false }]);
            break;
          case "tool.updated":
            setTools((t) => t.map((x) => (x.callId === e.callId && !x.done ? { ...x, content: e.partial.content } : x)));
            break;
          case "tool.completed":
            setTools((t) => t.map((x) => (x.callId === e.callId ? { ...x, done: true, isError: e.isError, content: e.result.content, approval: e.approval } : x)));
            break;
          case "message.completed":
            setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
            setDraft((d) => (d?.id === e.message.id ? null : d));
            break;
          case "run.completed":
            ended = true;
            setRunId(null);
            setDraft(null);
            setTools([]);
            break;
          case "run.failed":
            ended = true;
            setRunId(null);
            setDraft(null);
            setTools([]);
            if (!e.aborted) setError(e.error);
            break;
        }
      }
    } catch (e) {
      failure = e as Error;
    }
    return { started, ended, failure };
  }, []);

  return { messages, setMessages, draft, setDraft, tools, setTools, runId, setRunId, error, setError, consume };
}
