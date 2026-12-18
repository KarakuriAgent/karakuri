import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, Hand, Loader2, Menu, MoreHorizontal, SquareTerminal, X, type LucideIcon } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { cx } from "../components/ui";
import { accentOf } from "../lib/avatar";
import { api, type AgentProfile, type ChatMessage, type UserInput } from "../lib/api";
import { useSeen } from "../lib/attention";
import { useApp } from "../lib/store";
import { Composer } from "./Composer";
import { QuestionCard } from "./QuestionCard";
import { DraftView, MessageView } from "./Messages";
import { AskContext } from "./ToolCard";
import { AppHostContext, withAttached, type AppHost } from "./appContext";
import { canInnerScroll, createScrollFollow, handleScroll, jumpToBottom, onUserScrollIntent, syncLayout, syncResize } from "./scrollFollow";
import { toolCallViews } from "./toolCalls";
import type { Draft, ToolActivity } from "./useRunView";

export interface ConversationProps {
  onOpenSidebar(): void;
  /** 上の中央に出す相手。running の間はアイコンが動く */
  agent?: AgentProfile;
  onAgent(): void;
  /** 名前の下に一時的に出す説明 */
  note?: string;
  /** 名前の下に出し、押すと詳しく見られるもの */
  status?: { label: string; onClick(): void };
  /** 右上のメニュー */
  menu: { label: string; icon: LucideIcon; danger?: boolean; onClick(): void }[];
  info?: string;
  messages: ChatMessage[];
  draft: Draft | null;
  tools: ToolActivity[];
  running: boolean;
  error: string | null;
  clearError(): void;
  loading?: boolean;
  /** 会話がまだないときに、入力欄の上に出す。noComposer なら入力欄も出さない */
  empty: ReactNode;
  noComposer?: boolean;
  /** 会話の末尾（順番待ちなど） */
  tail?: ReactNode;
  /** tail に出している、ほかの Bot の確認待ち */
  elsewhere?: { id: string; label: string };
  older?: { hasMore: boolean; loading: boolean; load(): void };
  /** 入力欄の直上に出すモデル設定ピッカーなど（承認質問モード中は非表示にする） */
  modelControl?: ReactNode;
  composer: {
    onSend(input: UserInput): void;
    onStop(): void;
    restore: UserInput | null;
    sendWhileRunning?: boolean;
    disabled?: boolean;
    allowImages: boolean;
    placeholder?: string;
    onDraft?(text: string): void;
  };
}

const round = "flex size-10 items-center justify-center rounded-full bg-zinc-200/80 backdrop-blur hover:bg-zinc-300/80 dark:bg-[#34383c]/80 dark:hover:bg-[#44484c]";

/** 前の発言から間が空いたときに出す日時。今日なら時刻だけ */
function timeLabel(m: ChatMessage, prev?: ChatMessage): string | undefined {
  const at = new Date(m.createdAt);
  if (prev && at.getTime() - Date.parse(prev.createdAt) < 30 * 60_000) return undefined;
  const time = at.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.getFullYear() === now.getFullYear() ? "" : `${at.getFullYear()}年`}${at.getMonth() + 1}月${at.getDate()}日 ${time}`;
}

/** 見出し・会話・入力欄。チャットと Bot で共通の見た目 */
export function Conversation(p: ConversationProps) {
  const { bots, models, approvals, questions, toolProviders, report } = useApp();
  const modelsById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const promptProviders = toolProviders.filter((x) => x.enabled && x.prompts && p.agent?.tools.some((b) => b.providerId === x.id));
  const sessionId = p.messages[0]?.sessionId;
  const waiting = approvals.filter((a) => a.sessionId === sessionId);
  const asked = questions.filter((q) => q.sessionId === sessionId);
  useSeen([...waiting, ...asked]);
  const next = waiting[0] ?? asked[0];
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [menu, setMenu] = useState(false);
  const [askingId, setAskingId] = useState<string>();
  const [unsent, setUnsent] = useState<UserInput | null>(null);
  const [insertion, setInsertion] = useState<{ text: string }>();
  const [attached, setAttached] = useState<{ id: string; name: string; text: string }[]>([]);
  const scroll = useRef(createScrollFollow());
  const touchY = useRef<number | null>(null);
  const applyScrollTop = (el: HTMLDivElement, top: number) => {
    el.scrollTop = top;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    scroll.current.lastScrollTop = Math.min(Math.max(0, el.scrollTop), max);
    scroll.current.fromBottom = el.scrollHeight - el.scrollTop;
  };
  const followBottom = () => {
    const el = scroller.current;
    if (el) applyScrollTop(el, jumpToBottom(scroll.current, el));
    else scroll.current.following = true;
    setAtBottom(true);
  };
  const detach = (id: string) => setAttached((cur) => (cur.some((a) => a.id === id) ? cur.filter((a) => a.id !== id) : cur));
  const apps = useMemo<AppHost>(
    () => ({
      insert: (text) => setInsertion({ text }),
      attach: (id, name, text) => (text ? setAttached((cur) => [...cur.filter((a) => a.id !== id), { id, name, text }]) : detach(id)),
      resized: () => {
        const el = scroller.current;
        if (!el) return;
        const res = syncResize(scroll.current, el);
        if (res.nextScrollTop !== undefined) applyScrollTop(el, res.nextScrollTop);
        setAtBottom(res.following);
      },
    }),
    [],
  );
  const first = p.messages[0]?.id;

  // 末尾にいるときは追従する。上に足されたときは、読んでいた位置を保つ
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const res = syncLayout(scroll.current, el, first);
    if (res.nextScrollTop !== undefined) applyScrollTop(el, res.nextScrollTop);
    setAtBottom(res.following);
  }, [p.messages, p.draft, p.tools, p.running, p.tail, approvals, questions, first]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const res = syncResize(scroll.current, el);
      if (res.nextScrollTop !== undefined) applyScrollTop(el, res.nextScrollTop);
      setAtBottom(res.following);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const calls = useMemo(() => toolCallViews(p.messages, p.tools, p.running, approvals, questions), [p.messages, p.tools, p.running, approvals, questions]);
  const toolRunning = [...calls.values()].some((cs) => cs.some((c) => c.status === "running"));

  const isEmpty = !p.loading && p.messages.length === 0 && !p.running && !p.tail;
  const errorBanner = p.error && (
    <div className="mb-2 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <span className="flex-1 [overflow-wrap:anywhere]">{p.error}</span>
      <button onClick={p.clearError} aria-label="閉じる">
        <X className="size-4" />
      </button>
    </div>
  );
  // 先にほかで決まったら、印も消える
  const asking = waiting.find((a) => a.id === askingId);
  const together = asking ? waiting.filter((a) => a.runId === asking.runId).length : 0;
  const sendQuestion = async (input: UserInput) => {
    setAskingId(undefined);
    try {
      await api.askApproval(asking!.id, input.text);
    } catch (e) {
      report(e);
      setUnsent(input);
    }
  };
  const composer = (
    <Composer
      {...p.composer}
      promptProviders={promptProviders}
      insertion={insertion}
      attached={attached.map((a) => ({ ...a, remove: () => detach(a.id) }))}
      onSend={(i) => {
        setUnsent(null);
        followBottom();
        p.composer.onSend({ ...i, text: withAttached(i.text, attached) });
        setAttached([]);
      }}
      {...(asking && {
        onSend: (i: UserInput) => {
          followBottom();
          void sendQuestion(i);
        },
        question: { text: `この操作について質問します。${together > 1 ? `承認待ちの ${together} 件は` : ""}実行せずに、Bot が答えます`, onCancel: () => setAskingId(undefined) },
      })}
      restore={unsent ?? p.composer.restore}
      running={p.running}
      autoFocus={matchMedia("(pointer: fine)").matches}
    />
  );

  return (
    <AppHostContext.Provider value={apps}>
    <AskContext.Provider value={(a) => setAskingId(a.id)}>
      {/* 会話の上に浮かせる。後ろの文字は薄れて消える */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex h-32 items-start justify-between bg-linear-to-b from-white via-white/70 to-transparent px-3 pt-3 *:pointer-events-auto dark:from-[#191919] dark:via-[#191919]/70">
        <button className={cx(round, "relative md:invisible")} onClick={p.onOpenSidebar} aria-label="メニューを開く">
          <Menu className="size-5" />
          {approvals.length + questions.length > waiting.length + asked.length ? (
            <span className="absolute top-0 right-0 size-2.5 rounded-full bg-amber-500" role="img" aria-label="ほかの会話に返事待ちあり" />
          ) : (
            bots.some((b) => b.state.unread) && <span className="absolute top-0 right-0 size-2.5 rounded-full bg-blue-500" role="img" aria-label="新着あり" />
          )}
        </button>
        {p.agent && (
          <button className="absolute top-3 left-1/2 flex max-w-[55%] -translate-x-1/2 flex-col items-center" onClick={p.onAgent} title={`${p.agent.name} の設定`}>
            <Avatar agent={p.agent} working={p.running} className="size-14 text-2xl" />
            <span className="relative -mt-1.5 max-w-full truncate rounded-full bg-zinc-200/90 px-3 py-0.5 text-[13px] font-medium backdrop-blur dark:bg-[#34383c]/90">{p.agent.name}</span>
            {p.note && <span className="mt-1 animate-pulse text-xs text-zinc-500">{p.note}</span>}
          </button>
        )}
        {p.agent && p.status && (
          <button
            className={cx("absolute left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-zinc-200/90 px-3 py-1 text-xs text-zinc-700 backdrop-blur hover:bg-zinc-300 dark:bg-[#34383c]/90 dark:text-zinc-300 dark:hover:bg-[#44484c]", p.note ? "top-[7.25rem]" : "top-[5.75rem]")}
            onClick={p.status.onClick}
          >
            <SquareTerminal className="size-3.5" /> {p.status.label}
          </button>
        )}
        <div className="relative">
          <button className={round} onClick={() => setMenu((m) => !m)} aria-label="会話のメニュー" aria-expanded={menu}>
            <MoreHorizontal className="size-5" />
          </button>
          {menu && (
            <>
              <div className="fixed inset-0" onClick={() => setMenu(false)} />
              <div className="absolute top-12 right-0 w-60 overflow-hidden rounded-2xl border border-zinc-200 bg-white py-1.5 text-sm shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
                {p.info && <p className="px-4 pt-1 pb-2 text-xs text-zinc-500 [overflow-wrap:anywhere]">{p.info}</p>}
                {p.menu.map((m) => (
                  <button
                    key={m.label}
                    className={cx("flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800", m.danger && "text-red-600 dark:text-red-400")}
                    onClick={() => {
                      setMenu(false);
                      m.onClick();
                    }}
                  >
                    <m.icon className="size-4" /> {m.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </header>

      <div
        ref={scroller}
        className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
        style={{ "--accent": accentOf(p.agent) } as CSSProperties}
        onWheel={(e) => {
          if (e.deltaY === 0 || e.ctrlKey) return;
          const dir = e.deltaY < 0 ? "up" : "down";
          const el = e.currentTarget;
          if (canInnerScroll(e.target, el, dir)) return;
          setAtBottom(onUserScrollIntent(scroll.current, el, dir));
        }}
        onTouchStart={(e) => {
          touchY.current = e.touches.length === 1 ? (e.touches[0]?.clientY ?? null) : null;
        }}
        onTouchMove={(e) => {
          if (e.touches.length !== 1) {
            touchY.current = null;
            return;
          }
          const y = e.touches[0]?.clientY;
          const prev = touchY.current;
          if (y === undefined || prev === null) return;
          const dy = y - prev;
          if (Math.abs(dy) < 2) return;
          touchY.current = y;
          const dir = dy > 0 ? "up" : "down";
          const el = e.currentTarget;
          if (canInnerScroll(e.target, el, dir)) return;
          setAtBottom(onUserScrollIntent(scroll.current, el, dir));
        }}
        onTouchEnd={() => {
          touchY.current = null;
        }}
        onTouchCancel={() => {
          touchY.current = null;
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          setAtBottom(handleScroll(scroll.current, el));
          if (el.scrollTop < 200 && p.older?.hasMore && !p.older.loading) p.older.load();
        }}
      >
        {isEmpty ? (
          <div className="flex h-full flex-col items-center justify-center px-4 pb-24">
            {p.empty}
            {!p.noComposer && (
              <div className="w-full max-w-3xl">
                {errorBanner}
                {!asking && p.modelControl && <div className="mb-1.5 flex items-center">{p.modelControl}</div>}
                {composer}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto w-full max-w-3xl space-y-4 px-4 pt-32 pb-8">
            {p.older?.hasMore && (
              <div className="flex justify-center">
                <button className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={p.older.load} disabled={p.older.loading}>
                  {p.older.loading && <Loader2 className="size-3.5 animate-spin" />} 前のメッセージを読み込む
                </button>
              </div>
            )}
            {p.messages.map((m, i) => {
              const time = timeLabel(m, p.messages[i - 1]);
              return (
                <Fragment key={m.id}>
                  {time && <div className="py-2 text-center text-xs text-zinc-500">{time}</div>}
                  <MessageView m={m} calls={calls.get(m.id)} model={m.meta.modelId ? modelsById.get(m.meta.modelId) : undefined} />
                </Fragment>
              );
            })}
            {p.running && <DraftView draft={p.draft} toolRunning={toolRunning} />}
            {p.tail}
            {asked.filter((q) => q.background).map((q) => (
              <div key={q.id} data-waiting={q.id} className="w-fit max-w-full rounded-xl border border-amber-400 p-3 text-[13px] sm:max-w-[85%] dark:border-amber-600">
                <p className="mb-2 text-xs text-zinc-500">「{q.from}」で続いている処理からの質問</p>
                <QuestionCard question={q} />
              </div>
            ))}
          </div>
        )}
      </div>

      {!isEmpty && (
        <div className="relative shrink-0 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] focus-within:pb-4">
          {!atBottom && (
            <button
              className="absolute -top-12 left-1/2 -translate-x-1/2 rounded-full border border-zinc-200 bg-white p-2 shadow-md dark:border-zinc-700 dark:bg-zinc-900"
              onClick={followBottom}
              aria-label="最新へ"
            >
              <ArrowDown className="size-4" />
            </button>
          )}
          <div className="mx-auto w-full max-w-3xl">
            {errorBanner}
            {(next || p.elsewhere) && (
              <button
                className="mb-2 flex w-full items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-left text-sm text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                onClick={() => scroller.current?.querySelector(`[data-waiting="${(next ?? p.elsewhere)!.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
              >
                <Hand className="size-4 shrink-0" />
                {!next ? p.elsewhere!.label : waiting.length ? `承認待ちです${waiting.length > 1 ? `（${waiting.length} 件）` : ""}。許可か拒否を選ぶか、質問してください` : `「${asked[0]!.from}」が返事を待っています${asked.length > 1 ? `（ほか ${asked.length - 1} 件）` : ""}`}
              </button>
            )}
            {!asking && p.modelControl && <div className="mb-1.5 flex items-center">{p.modelControl}</div>}
            {composer}
            <p className="mt-2 hidden text-center text-xs text-zinc-400 sm:block">Enter で送信 · Shift+Enter で改行</p>
          </div>
        </div>
      )}
    </AskContext.Provider>
    </AppHostContext.Provider>
  );
}
