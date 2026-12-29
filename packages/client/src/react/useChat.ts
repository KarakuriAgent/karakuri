import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type ChatMessage, type UserInput } from "../api";
import { CACHE_WRITE_DELAY, cacheKeys, cacheableMessages } from "../cache";
import { useApp } from "./AppProvider";
import { useClient } from "./context";
import { useRunView } from "./useRunView";

/** 新しいチャットで作ったセッションへ、遷移後に送る入力 */
export const pendingSends = new Map<string, UserInput>();

export function useChat(sessionId: string | undefined, onRunEnd: () => void) {
  const { onEvent } = useApp();
  const { api, attention, platform } = useClient();
  const { messages, setMessages, draft, setDraft, tools, setTools, runId, setRunId, error, setError, compacting, compaction, setCompaction, consume } = useRunView();
  const [loading, setLoading] = useState(false);
  /** 届かなかった入力。入力欄に戻す */
  const [rejected, setRejected] = useState<UserInput | null>(null);
  const known = useRef(new Set<string>());
  known.current = new Set(messages.map((m) => m.id));
  const streamAbort = useRef<AbortController | null>(null);
  const sendingLocal = useRef(false);
  const followedRuns = useRef(new Set<string>());
  /** サーバーから履歴を読み終えた会話。写しを書くのは、その後だけ */
  const synced = useRef<string | undefined>(undefined);
  const onRunEndRef = useRef(onRunEnd);
  onRunEndRef.current = onRunEnd;

  /** 接続が切れた実行に繋ぎ直す。もう終わっていれば履歴を読み直す */
  const recover = useCallback(
    async (sid: string, signal: AbortSignal) => {
      for (let i = 0; i < 6 && !signal.aborted; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 300 : 2000));
        if (signal.aborted) return;
        try {
          const { activeRunId } = await api.session(sid);
          if (activeRunId) {
            if ((await consume(api.runEvents(activeRunId, signal))).ended) return;
            continue;
          }
          const saved = await api.messages(sid);
          if (signal.aborted) return;
          setMessages(saved);
          setDraft(null);
          setTools([]);
          return;
        } catch (e) {
          if (e instanceof ApiError && e.status < 500) break;
        }
      }
      if (!signal.aborted) setError("サーバーとの接続が切れました。返信はサーバーで続いていることがあります。画面を読み込み直してください");
    },
    [consume],
  );

  // セッションの読み込み（実行中なら途中から繋ぐ）
  useEffect(() => {
    setMessages([]);
    setDraft(null);
    setTools([]);
    setError(null);
    setRunId(null);
    setCompaction(null);
    followedRuns.current.clear();
    synced.current = undefined;
    if (!sessionId) return;
    const ac = new AbortController();
    streamAbort.current = ac;
    setLoading(true);
    let got = false;
    /** 写しから出したメッセージ */
    const cached = new Set<string>();
    // 写しがあれば先に出す。サーバーの方が先に届いたら使わない
    void platform.cache
      ?.get<ChatMessage[]>(cacheKeys.chat(sessionId))
      .then((c) => {
        if (!c || got || ac.signal.aborted) return;
        for (const m of c) cached.add(m.id);
        setMessages((cur) => [...c, ...cur]);
        setLoading(false);
      })
      .catch(() => {});
    (async () => {
      try {
        const [detail, msgs] = await Promise.all([api.session(sessionId), api.messages(sessionId)]);
        if (ac.signal.aborted) return;
        got = true;
        const ctx = detail.context;
        setCompaction(ctx?.summary !== undefined ? { startMessageId: ctx.startMessageId, summary: ctx.summary } : null);
        // 写しを出している間に送ったものは残す
        setMessages((cur) => {
          const ids = new Set(msgs.map((m) => m.id));
          return [...msgs, ...cur.filter((m) => !ids.has(m.id) && !cached.has(m.id))];
        });
        synced.current = sessionId;
        setLoading(false);
        if (!detail.activeRunId) attention.reportSeen([msgs.at(-1)?.meta.runId]);
        const pending = pendingSends.get(sessionId);
        if (pending) {
          pendingSends.delete(sessionId);
          void sendInner(sessionId, pending, ac);
        } else if (detail.activeRunId) {
          followedRuns.current.add(detail.activeRunId);
          // 既に保存済みのものと重複しないよう、そのまま流す（id で重複排除）
          const r = await consume(api.runEvents(detail.activeRunId, ac.signal));
          if (!r.ended) await recover(sessionId, ac.signal);
          if (ac.signal.aborted) return;
          setRunId(null);
          onRunEndRef.current();
        }
      } catch (e) {
        if (!ac.signal.aborted) {
          setError((e as Error).message);
          setLoading(false);
        }
      }
    })();

    const off = onEvent((e) => {
      if (ac.signal.aborted) return;
      if (e === "ready") {
        if (!sendingLocal.current) {
          void api
            .messages(sessionId)
            .then((saved) => !ac.signal.aborted && setMessages(saved))
            .catch(() => {});
        }
        return;
      }
      if (e.event.type === "call.marker" && e.event.sessionId === sessionId) {
        const marker = e.event.message;
        setMessages((cur) => (cur.some((m) => m.id === marker.id) ? cur : [...cur, marker]));
        return;
      }
      if (!("sessionId" in e) || e.sessionId !== sessionId) return;
      if (e.event.type === "run.started" && !sendingLocal.current && !followedRuns.current.has(e.event.runId)) {
        const rid = e.event.runId;
        followedRuns.current.add(rid);
        void (async () => {
          setRunId(rid);
          const r = await consume(api.runEvents(rid, ac.signal));
          if (!r.ended && !ac.signal.aborted) await recover(sessionId, ac.signal);
          if (ac.signal.aborted) return;
          setRunId(null);
          setDraft(null);
          onRunEndRef.current();
        })();
      }
    });

    return () => {
      off();
      ac.abort(); // 画面を離れても実行はサーバーで続く
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // 実行していないときに、履歴の写しを書き直す
  useEffect(() => {
    if (!sessionId || runId !== null || synced.current !== sessionId || !platform.cache) return;
    const t = setTimeout(() => void platform.cache?.set(cacheKeys.chat(sessionId), cacheableMessages(messages)).catch(() => {}), CACHE_WRITE_DELAY);
    return () => clearTimeout(t);
  }, [sessionId, runId, messages, platform]);

  const sendInner = useCallback(
    async (sid: string, input: UserInput, ac: AbortController) => {
      sendingLocal.current = true;
      setError(null);
      setRejected(null);
      const before = known.current;
      const optimisticId = `local-${Date.now()}`;
      setMessages((m) => [
        ...m,
        {
          id: optimisticId,
          sessionId: sid,
          role: "user",
          parts: [{ type: "text", text: input.text }, ...[...(input.images ?? []), ...(input.attachments ?? [])].map((i) => ({ type: "image" as const, mimeType: i.mimeType, data: i.data }))],
          meta: {},
          createdAt: new Date().toISOString(),
        },
      ]);
      setRunId("pending");
      try {
        const r = await consume(api.send(sid, input, ac.signal), optimisticId, (ev) => {
          if (ev.type === "run.started") followedRuns.current.add(ev.runId);
        });
        if (ac.signal.aborted) return;
        let delivered = r.started;
        if (!r.started && !(r.failure instanceof ApiError)) {
          // 応答を受け取れなかっただけで、届いていることもある
          const saved = await api.messages(sid).catch(() => undefined);
          delivered = !!saved?.some((m) => m.role === "user" && !before.has(m.id));
          if (delivered) setMessages(saved!);
        }
        if (!delivered) {
          setMessages((m) => m.filter((x) => x.id !== optimisticId));
          setRejected(input);
          setError(r.failure?.message ?? "送信できませんでした");
        } else if (!r.ended) {
          await recover(sid, ac.signal);
        }
        if (ac.signal.aborted) return;
        setRunId(null);
        setDraft(null);
        onRunEndRef.current();
      } finally {
        sendingLocal.current = false;
      }
    },
    [consume, recover],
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

  return { messages, draft, tools, running: runId !== null, error, loading, rejected, compacting, compaction, send, abort, clearError: () => setError(null) };
}
