import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, Loader2, PanelLeft, X } from "lucide-react";
import type { ChatMessage, UserInput } from "../lib/api";
import { useApp } from "../lib/store";
import { Composer } from "./Composer";
import { DraftView, MessageView } from "./Messages";
import type { Draft, ToolActivity } from "./useRunView";

export interface ConversationProps {
  onOpenSidebar(): void;
  /** 見出しの左側・右側 */
  title: ReactNode;
  actions?: ReactNode;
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
  older?: { hasMore: boolean; loading: boolean; load(): void };
  composer: {
    onSend(input: UserInput): void;
    onStop(): void;
    restore: UserInput | null;
    sendWhileRunning?: boolean;
    disabled?: boolean;
    allowImages: boolean;
    placeholder?: string;
  };
}

/** 見出し・会話・入力欄。チャットと Bot で共通の見た目 */
export function Conversation(p: ConversationProps) {
  const { bots } = useApp();
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const first = p.messages[0]?.id;
  const anchor = useRef<{ first?: string; fromBottom: number }>({ fromBottom: 0 });

  // 末尾にいるときは追従する。上に足されたときは、読んでいた位置を保つ
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom) el.scrollTop = el.scrollHeight;
    else if (anchor.current.first !== first) el.scrollTop = el.scrollHeight - anchor.current.fromBottom;
    anchor.current = { first, fromBottom: el.scrollHeight - el.scrollTop };
  }, [p.messages, p.draft, p.tools, p.tail, first, atBottom]);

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
  const composer = <Composer {...p.composer} running={p.running} autoFocus={matchMedia("(pointer: fine)").matches} />;

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <button className="relative rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800" onClick={p.onOpenSidebar} aria-label="サイドバーを開く">
          <PanelLeft className="size-5" />
          {bots.some((b) => b.state.unread) && <span className="absolute top-1 right-1 size-2 rounded-full bg-blue-500" aria-label="新着あり" />}
        </button>
        {p.title}
        <div className="flex-1" />
        {p.actions}
      </header>

      <div
        ref={scroller}
        className="relative flex-1 overflow-y-auto [overflow-anchor:none]"
        onScroll={(e) => {
          const el = e.currentTarget;
          anchor.current.fromBottom = el.scrollHeight - el.scrollTop;
          setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
          if (el.scrollTop < 200 && p.older?.hasMore && !p.older.loading) p.older.load();
        }}
      >
        {isEmpty ? (
          <div className="flex h-full flex-col items-center justify-center px-4 pb-24">
            {p.empty}
            {!p.noComposer && (
              <div className="w-full max-w-3xl">
                {errorBanner}
                {composer}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto w-full max-w-3xl space-y-8 px-4 pt-4 pb-10">
            {p.older?.hasMore && (
              <div className="flex justify-center">
                <button className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={p.older.load} disabled={p.older.loading}>
                  {p.older.loading && <Loader2 className="size-3.5 animate-spin" />} 前のメッセージを読み込む
                </button>
              </div>
            )}
            {p.messages.map((m) => (
              <MessageView key={m.id} m={m} />
            ))}
            {p.running && <DraftView draft={p.draft} tools={p.tools} />}
            {p.tail}
          </div>
        )}
      </div>

      {!isEmpty && (
        <div className="relative shrink-0 px-4 pb-4">
          {!atBottom && (
            <button
              className="absolute -top-12 left-1/2 -translate-x-1/2 rounded-full border border-zinc-200 bg-white p-2 shadow-md dark:border-zinc-700 dark:bg-zinc-900"
              onClick={() => setAtBottom(true)}
              aria-label="最新へ"
            >
              <ArrowDown className="size-4" />
            </button>
          )}
          <div className="mx-auto w-full max-w-3xl">
            {errorBanner}
            {composer}
            <p className="mt-2 hidden text-center text-xs text-zinc-400 sm:block">Enter で送信 · Shift+Enter で改行</p>
          </div>
        </div>
      )}
    </>
  );
}
