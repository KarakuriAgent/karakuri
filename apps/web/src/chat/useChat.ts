import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ChatMessage, type RunEvent, type UserInput } from "../lib/api";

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
}

/** 新しいチャットで作ったセッションへ、遷移後に送る入力 */
export const pendingSends = new Map<string, UserInput>();

export function useChat(sessionId: string | undefined, onRunEnd: () => void) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tools, setTools] = useState<ToolActivity[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const streamAbort = useRef<AbortController | null>(null);
  const onRunEndRef = useRef(onRunEnd);
  onRunEndRef.current = onRunEnd;

  const consume = useCallback(async (events: AsyncGenerator<RunEvent>, optimisticId?: string) => {
    try {
      for await (const e of events) {
        switch (e.type) {
          case "run.started":
            setRunId(e.runId);
            setMessages((m) => {
              const rest = optimisticId ? m.filter((x) => x.id !== optimisticId) : m;
              return rest.some((x) => x.id === e.userMessage.id) ? rest : [...rest, e.userMessage];
            });
            break;
          case "message.started":
            setDraft({ id: e.messageId, text: "", thinking: "" });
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
          case "tool.completed":
            setTools((t) => t.map((x) => (x.callId === e.callId ? { ...x, done: true, isError: e.isError } : x)));
            break;
          case "message.completed":
            setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
            setDraft((d) => (d?.id === e.message.id ? null : d));
            break;
          case "run.completed":
            setRunId(null);
            setDraft(null);
            setTools([]);
            break;
          case "run.failed":
            setRunId(null);
            setDraft(null);
            setTools([]);
            if (!e.aborted) setError(e.error);
            break;
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setRunId(null);
      onRunEndRef.current();
    }
  }, []);

  // セッションの読み込み（実行中なら途中から繋ぐ）
  useEffect(() => {
    setMessages([]);
    setDraft(null);
    setTools([]);
    setError(null);
    setRunId(null);
    if (!sessionId) return;
    const ac = new AbortController();
    streamAbort.current = ac;
    setLoading(true);
    (async () => {
      try {
        const [detail, msgs] = await Promise.all([api.session(sessionId), api.messages(sessionId)]);
        if (ac.signal.aborted) return;
        setMessages(msgs);
        setLoading(false);
        const pending = pendingSends.get(sessionId);
        if (pending) {
          pendingSends.delete(sessionId);
          void sendInner(sessionId, pending, ac);
        } else if (detail.activeRunId) {
          // 既に保存済みのものと重複しないよう、そのまま流す（id で重複排除）
          void consume(api.runEvents(detail.activeRunId, ac.signal));
        }
      } catch (e) {
        if (!ac.signal.aborted) {
          setError((e as Error).message);
          setLoading(false);
        }
      }
    })();
    return () => ac.abort(); // 画面を離れても実行はサーバーで続く
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const sendInner = useCallback(
    async (sid: string, input: UserInput, ac: AbortController) => {
      setError(null);
      const optimisticId = `local-${Date.now()}`;
      setMessages((m) => [
        ...m,
        {
          id: optimisticId,
          sessionId: sid,
          role: "user",
          parts: [{ type: "text", text: input.text }, ...(input.images ?? []).map((i) => ({ type: "image" as const, ...i }))],
          meta: {},
          createdAt: new Date().toISOString(),
        },
      ]);
      setRunId("pending");
      try {
        await consume(api.send(sid, input, ac.signal), optimisticId);
      } catch (e) {
        setMessages((m) => m.filter((x) => x.id !== optimisticId));
        setError((e as Error).message);
        setRunId(null);
      }
    },
    [consume],
  );

  const send = useCallback(
    (input: UserInput) => {
      if (!sessionId || !streamAbort.current) return;
      void sendInner(sessionId, input, streamAbort.current);
    },
    [sessionId, sendInner],
  );

  const abort = useCallback(async () => {
    if (sessionId) await api.abort(sessionId);
  }, [sessionId]);

  return { messages, draft, tools, running: runId !== null, error, loading, send, abort, clearError: () => setError(null) };
}
