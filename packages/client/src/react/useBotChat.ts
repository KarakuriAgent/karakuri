import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type BotSendInput, type ChatMessage, type InboxItem, type UserInput } from "../api";
import { CACHE_WRITE_DELAY, cacheKeys, cacheableMessages } from "../cache";
import { useApp } from "./AppProvider";
import { useClient } from "./context";
import { useRunView } from "./useRunView";

/** Bot の会話。送信はすぐ終わり、進み具合は全体のイベントと、実行ごとのイベントで受け取る */
export function useBotChat(botId: string) {
  const { onEvent } = useApp();
  const { api, attention, platform } = useClient();
  const view = useRunView();
  const { messages, setMessages, setDraft, setTools, setRunId, setError, consume } = view;
  const [pending, setPending] = useState<InboxItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [rejected, setRejected] = useState<UserInput | null>(null);

  const ids = useRef(new Set<string>());
  ids.current = new Set(messages.map((m) => m.id));
  /** これまでに見た受信箱の ID */
  const seen = useRef(new Set<string>());
  /** 読み直すたびに作り直す。前の購読はやめる */
  const session = useRef<{ ac: AbortController; ready: boolean; missed?: string; tail: Promise<void>; followed: Set<string> }>(undefined);

  const syncRef = useRef<() => void>(() => {});
  /** サーバーから会話を読み終えた Bot。写しを書くのは、その後だけ */
  const synced = useRef<string | undefined>(undefined);

  const follow = useCallback(
    (runId: string) => {
      const s = session.current;
      if (!s || s.followed.has(runId)) return;
      s.followed.add(runId);
      s.tail = s.tail.then(async () => {
        if (s.ac.signal.aborted) return;
        setRunId(runId);
        const r = await consume(api.runEvents(runId, s.ac.signal), undefined, (e) => {
          if (e.type === "run.started") setPending((p) => p.filter((i) => i.status !== "running"));
          if (e.type === "message.injected") setPending((p) => p.filter((i) => i.id !== e.inboxId));
        });
        if (r.ended || s.ac.signal.aborted) return;
        await new Promise((ok) => setTimeout(ok, 1500)); // 途中で切れた
        if (!s.ac.signal.aborted) syncRef.current();
      });
    },
    [consume, setRunId],
  );

  /** 会話を読み直し、実行中ならつなぐ */
  const sync = useCallback(async () => {
    session.current?.ac.abort();
    const s: NonNullable<typeof session.current> = { ac: new AbortController(), ready: false, tail: Promise.resolve(), followed: new Set() };
    session.current = s;
    try {
      const [chat, page] = await Promise.all([api.botChat(botId), api.botMessages(botId)]);
      if (s.ac.signal.aborted) return;
      setMessages((cur) => {
        // 読み込み済みの古い履歴は残す
        const i = page.messages[0] ? cur.findIndex((m) => m.id === page.messages[0]!.id) : -1;
        if (i < 0) setHasMore(page.hasMore);
        return i > 0 ? [...cur.slice(0, i), ...page.messages] : page.messages;
      });
      for (const i of chat.pending) seen.current.add(i.id);
      setPending(chat.pending);
      attention.reportSeen([chat.lastRun?.runId]);
      setDraft(null);
      setTools([]);
      setRunId(null);
      if (chat.lastRun?.error && !page.messages.at(-1)?.meta.error) setError(chat.lastRun.error);
      setLoading(false);
      synced.current = botId;
      s.ready = true;
      const run = chat.activeRunId ?? s.missed;
      if (run) follow(run);
    } catch (e) {
      if (s.ac.signal.aborted) return;
      setLoading(false);
      setError((e as Error).message); // つなぎ直したときに、また読み直す
    }
  }, [botId, follow, setDraft, setError, setMessages, setRunId, setTools]);
  syncRef.current = () => void sync();

  useEffect(() => {
    synced.current = undefined;
    // 写しがあれば先に出す。サーバーの方が先に届いたら使わない
    void platform.cache
      ?.get<{ messages: ChatMessage[]; hasMore: boolean }>(cacheKeys.bot(botId))
      .then((c) => {
        if (!c || session.current?.ready) return;
        setMessages((cur) => (cur.length ? cur : c.messages));
        setHasMore(c.hasMore);
        setLoading(false);
      })
      .catch(() => {});
    void sync();
    const off = onEvent((e) => {
      if (e === "ready") return void sync();
      if (e.agentId !== botId) return;
      const s = session.current;
      const ev = e.event;
      switch (ev.type) {
        case "run.started":
          if (s?.ready) follow(ev.runId);
          else if (s) s.missed = ev.runId;
          break;
        case "call.marker":
        case "message.posted":
          setMessages((cur) => (cur.some((m) => m.id === ev.message.id) ? cur : [...cur, ev.message]));
          break;
        case "message.updated":
          setMessages((cur) => cur.map((m) => (m.id === ev.message.id ? ev.message : m)));
          break;
        case "message.removed":
          setMessages((cur) => cur.filter((m) => m.id !== ev.messageId));
          break;
        case "inbox.updated": {
          const { item } = ev;
          const isNew = !seen.current.has(item.id);
          seen.current.add(item.id);
          setPending((p) => {
            const i = p.findIndex((x) => x.id === item.id);
            if (item.status === "queued" || item.status === "running") return i >= 0 ? p.map((x) => (x.id === item.id ? { ...x, ...item } : x)) : isNew ? [...p, item] : p;
            return i >= 0 ? p.filter((x) => x.id !== item.id) : p;
          });
          if (item.status === "failed" && !item.runId) setError(item.error ?? "実行できませんでした");
          break;
        }
        case "chat.reset":
          seen.current.clear();
          setError(null);
          setMessages([]);
          setHasMore(false);
          void sync();
          break;
        case "memory.updating":
          setOrganizing(true);
          break;
        case "memory.updated":
        case "memory.failed":
          setOrganizing(false);
          break;
      }
    });
    return () => {
      off();
      session.current?.ac.abort(); // 画面を離れても、実行はサーバーで続く
    };
  }, [botId, follow, onEvent, platform, setError, setMessages, sync]);

  // 実行していないときに、最後のページの写しを書き直す
  useEffect(() => {
    if (view.runId !== null || synced.current !== botId || !platform.cache) return;
    const kept = cacheableMessages(messages);
    const value = { messages: kept, hasMore: hasMore || kept.length < messages.filter((m) => !m.id.startsWith("local-")).length };
    const t = setTimeout(() => void platform.cache?.set(cacheKeys.bot(botId), value).catch(() => {}), CACHE_WRITE_DELAY);
    return () => clearTimeout(t);
  }, [botId, view.runId, messages, hasMore, platform]);

  const send = async (input: BotSendInput) => {
    setError(null);
    setRejected(null);
    const before = { messages: ids.current, inbox: new Set(seen.current) };
    try {
      const r = await api.sendBot(botId, input);
      // 普通はイベントで先に届いている。届いていなければ読み直す
      setTimeout(() => {
        if (!seen.current.has(r.inboxId) && !session.current?.ac.signal.aborted) void sync();
      }, 1000);
    } catch (e) {
      if (!(e instanceof ApiError)) {
        // 応答を受け取れなかっただけで、届いていることもある
        const [chat, page] = await Promise.all([api.botChat(botId), api.botMessages(botId)]).catch(() => [undefined, undefined]);
        const delivered =
          chat?.pending.some((i) => !before.inbox.has(i.id) && i.text === input.text) ||
          page?.messages.some((m) => !before.messages.has(m.id) && m.role === "user" && m.parts.some((p) => p.type === "text" && p.text === input.text));
        if (delivered) return void sync();
      }
      setRejected(input);
      setError((e as Error).message);
    }
  };

  const loadOlder = async () => {
    const before = messages[0]?.id;
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await api.botMessages(botId, { before });
      setMessages((cur) => (cur[0]?.id === before ? [...page.messages, ...cur] : cur));
      setHasMore(page.hasMore);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  /** そのメッセージまで読み込む（検索の結果から飛ぶとき）。この会話に無ければ false */
  const reveal = useCallback(
    async (messageId: string): Promise<boolean> => {
      if (ids.current.has(messageId)) return true;
      try {
        const page = await api.botMessages(botId, { through: messageId });
        const got = new Set(page.messages.map((m) => m.id));
        // 読み込んでいたものは、すべてこのページの中にある。間に届いたものと、送信中のものだけを後ろに残す
        setMessages((cur) => [...page.messages, ...cur.filter((m) => !got.has(m.id))]);
        setHasMore(page.hasMore);
        return true;
      } catch {
        return false;
      }
    },
    [api, botId, setMessages],
  );

  return {
    reveal,
    messages,
    draft: view.draft,
    tools: view.tools,
    running: view.runId !== null,
    error: view.error,
    clearError: () => setError(null),
    loading,
    pending,
    organizing,
    rejected,
    older: { hasMore, loading: loadingOlder, load: () => void loadOlder() },
    send,
  };
}
