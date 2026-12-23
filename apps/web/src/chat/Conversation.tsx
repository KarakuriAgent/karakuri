import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, Hand, Loader2, Menu, Mic, MicOff, MoreHorizontal, Phone, PhoneOff, SquareTerminal, Volume2, VolumeX, X, type LucideIcon } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { cx } from "../components/ui";
import { accentOf } from "../lib/avatar";
import { api, type AgentProfile, type ChatMessage, type UserInput } from "../lib/api";
import { useSeen } from "@karakuri/client/react";
import { useApp } from "../lib/store";
import { Composer } from "./Composer";
import { QuestionCard } from "./QuestionCard";
import { CompactingNote, CompactionDivider, DraftView, LiveVoiceTranscript, MessageView } from "./Messages";
import type { VoiceAgentPhase } from "./useVoiceCall";
import { AskContext, ToolCard } from "./ToolCard";
import { AppHostContext, withAttached, type AppHost } from "./appContext";
import { canInnerScroll, createScrollFollow, handleScroll, jumpToBottom, onUserScrollIntent, syncLayout, syncResize } from "./scrollFollow";
import { timeLabel, toolCallViews } from "@karakuri/client";
import { useMessageFocus } from "../lib/router";
import type { Draft, ToolActivity } from "@karakuri/client";

export interface ConversationVoiceProps {
  available: boolean;
  active: boolean;
  connecting: boolean;
  phase: VoiceAgentPhase;
  phaseLabel?: string;
  userSpeaking: boolean;
  liveTranscript: string;
  micMuted: boolean;
  speakerMuted: boolean;
  elapsedSeconds: number;
  level: number;
  onStart(): void;
  onStop(): void;
  onToggleMic(): void;
  onToggleSpeaker(): void;
}

export interface ConversationProps {
  onOpenSidebar(): void;
  /** 上の中央に出す相手。running の間はアイコンが動く */
  agent?: AgentProfile;
  onAgent(): void;
  /** リアルタイム音声通話の状態と操作 */
  voiceCall?: ConversationVoiceProps;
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
  /** 会話が長くなったので、古い部分を要約している（チャットだけ） */
  compacting?: boolean;
  /** モデルに渡す会話の境目と、それより前を置き換えた要約（チャットだけ） */
  compaction?: { startMessageId: string; summary: string } | null;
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
  /** 検索の結果から飛ぶとき、そのメッセージまで読み込む（Bot の会話）。無ければ false */
  reveal?(messageId: string): Promise<boolean>;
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

function formatCallTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function callStatusText(v: ConversationVoiceProps): string {
  if (v.connecting) return "接続中…";
  if (v.phase === "speaking") return v.speakerMuted ? "話し中（スピーカー消音）" : "話し中";
  if (v.phase === "thinking") return "考えています…";
  if (v.phase === "tool") return v.phaseLabel ? `道具を実行中: ${v.phaseLabel}` : "道具を実行中…";
  if (v.phase === "waiting_approval") return "承認待ち（承認か拒否で答えてください）";
  if (v.micMuted) return "マイク消音中";
  if (v.userSpeaking) return "聞き取り中…";
  return "聴いています";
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
  const focus = useMessageFocus();
  /** 飛んだ先の発言。しばらく色を付ける */
  const [marked, setMarked] = useState<string>();
  const revealing = useRef<string>(undefined);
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
  const inCall = Boolean(p.voiceCall?.active || p.voiceCall?.connecting);
  const lastUserText = useMemo(() => {
    for (let i = p.messages.length - 1; i >= 0; i--) {
      const m = p.messages[i]!;
      if (m.role === "user") {
        return m.parts.flatMap((pt) => (pt.type === "text" ? [pt.text] : [])).join("\n\n").trim();
      }
    }
    return "";
  }, [p.messages]);
  const liveTranscript =
    inCall && p.voiceCall?.liveTranscript.trim() && p.voiceCall.liveTranscript.trim() !== lastUserText
      ? p.voiceCall.liveTranscript
      : "";

  // 末尾にいるときは追従する。上に足されたときは、読んでいた位置を保つ
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const res = syncLayout(scroll.current, el, first);
    if (res.nextScrollTop !== undefined) applyScrollTop(el, res.nextScrollTop);
    setAtBottom(res.following);
  }, [p.messages, p.draft, p.tools, p.running, p.tail, approvals, questions, first, inCall, liveTranscript]);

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

  // 検索の結果から開いたとき、その発言の位置まで飛ぶ。読み込んでいなければ、先に読み込む
  useEffect(() => {
    const id = focus.messageId;
    if (!id || p.loading) return;
    if (!p.messages.some((m) => m.id === id)) {
      if (!p.reveal || revealing.current === id) return; // チャットは全部を読み込むので、届くのを待つ
      revealing.current = id;
      void p.reveal(id).then((ok) => !ok && focus.clear());
      return;
    }
    const frame = requestAnimationFrame(() => {
      const box = scroller.current;
      const el = box?.querySelector(`[data-message="${CSS.escape(id)}"]`);
      if (!box || !el) return;
      el.scrollIntoView({ block: "center" });
      scroll.current.following = false;
      scroll.current.lastScrollTop = box.scrollTop;
      scroll.current.fromBottom = box.scrollHeight - box.scrollTop;
      setAtBottom(false);
      setMarked(id);
      revealing.current = undefined;
      focus.clear();
    });
    return () => cancelAnimationFrame(frame);
  }, [focus.messageId, p.loading, p.messages]);

  useEffect(() => {
    if (!marked) return;
    const t = setTimeout(() => setMarked(undefined), 2500);
    return () => clearTimeout(t);
  }, [marked]);

  const calls = useMemo(() => toolCallViews(p.messages, p.tools, p.running, approvals, questions), [p.messages, p.tools, p.running, approvals, questions]);
  const toolRunning = [...calls.values()].some((cs) => cs.some((c) => c.status === "running"));

  // プラグインからの承認は、どの道具の呼び出しにも結び付かないので、末尾に出す
  const requested = waiting.filter((a) => a.source);
  const isEmpty = !p.loading && p.messages.length === 0 && !p.running && !p.tail && !inCall && !requested.length;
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
      <header
        className={cx(
          "pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between bg-linear-to-b px-3 pt-3 transition-[height] duration-300 *:pointer-events-auto",
          inCall
            ? "h-60 from-white via-white/90 to-transparent dark:from-[#191919] dark:via-[#191919]/90"
            : "h-32 from-white via-white/70 to-transparent dark:from-[#191919] dark:via-[#191919]/70",
        )}
      >
        <button className={cx(round, "relative md:invisible")} onClick={p.onOpenSidebar} aria-label="メニューを開く">
          <Menu className="size-5" />
          {approvals.length + questions.length > waiting.length + asked.length ? (
            <span className="absolute top-0 right-0 size-2.5 rounded-full bg-amber-500" role="img" aria-label="ほかの会話に返事待ちあり" />
          ) : (
            bots.some((b) => b.state.unread) && <span className="absolute top-0 right-0 size-2.5 rounded-full bg-blue-500" role="img" aria-label="新着あり" />
          )}
        </button>
        {p.agent && (
          <div className="absolute top-3 left-1/2 flex max-w-[70%] -translate-x-1/2 flex-col items-center">
            <button className="flex flex-col items-center" onClick={p.onAgent} title={`${p.agent.name} の設定`}>
              <span className="relative inline-flex items-center justify-center">
                {inCall && p.voiceCall && (
                  <span
                    className={cx(
                      "pointer-events-none absolute -inset-1.5 rounded-full transition-transform duration-75",
                      p.voiceCall.userSpeaking
                        ? "bg-emerald-500/25 ring-2 ring-emerald-500/60"
                        : p.voiceCall.phase === "speaking"
                          ? "bg-(--accent)/25 ring-2 ring-(--accent)/60"
                          : "bg-zinc-400/15 ring-1 ring-zinc-400/35",
                    )}
                    style={{
                      transform: `scale(${(1 + p.voiceCall.level * 0.24).toFixed(3)})`,
                    }}
                  />
                )}
                <Avatar
                  agent={p.agent}
                  working={p.running || (inCall && (p.voiceCall?.phase === "thinking" || p.voiceCall?.phase === "tool"))}
                  className={cx("transition-all duration-300", inCall ? "size-20 text-3xl sm:size-24" : "size-14 text-2xl")}
                />
              </span>
              <span className="relative -mt-1.5 max-w-full truncate rounded-full bg-zinc-200/90 px-3 py-0.5 text-[13px] font-medium backdrop-blur dark:bg-[#34383c]/90">
                {p.agent.name}
              </span>
            </button>

            {inCall && p.voiceCall ? (
              <>
                <span className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  <span
                    className={cx(
                      "size-2 rounded-full",
                      p.voiceCall.connecting
                        ? "animate-pulse bg-amber-500"
                        : p.voiceCall.micMuted
                          ? "bg-zinc-400"
                          : "animate-pulse bg-emerald-500",
                    )}
                  />
                  {callStatusText(p.voiceCall)}
                  {p.voiceCall.active && <span className="font-mono text-zinc-500">· {formatCallTimer(p.voiceCall.elapsedSeconds)}</span>}
                </span>
                <div className="mt-2 inline-flex items-center gap-2 rounded-full border border-zinc-200/90 bg-white/95 px-2.5 py-1.5 shadow-lg backdrop-blur dark:border-zinc-700/80 dark:bg-[#2a2d30]/95">
                  <button
                    type="button"
                    onClick={p.voiceCall.onToggleSpeaker}
                    aria-label={p.voiceCall.speakerMuted ? "スピーカー消音を解除" : "スピーカーを消音"}
                    title={p.voiceCall.speakerMuted ? "スピーカー消音を解除" : "スピーカーを消音"}
                    className={cx(
                      "flex size-9 items-center justify-center rounded-full transition-colors",
                      p.voiceCall.speakerMuted
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                        : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-700/70",
                    )}
                  >
                    {p.voiceCall.speakerMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={p.voiceCall.onToggleMic}
                    aria-label={p.voiceCall.micMuted ? "マイク消音を解除" : "マイクを消音"}
                    title={p.voiceCall.micMuted ? "マイク消音を解除" : "マイクを消音"}
                    className={cx(
                      "flex size-9 items-center justify-center rounded-full transition-colors",
                      p.voiceCall.micMuted
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                        : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-700/70",
                    )}
                  >
                    {p.voiceCall.micMuted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={p.voiceCall.onStop}
                    aria-label="通話を終了"
                    title="通話を終了"
                    className="flex size-9 items-center justify-center rounded-full bg-red-500 text-white transition-colors hover:bg-red-600"
                  >
                    <PhoneOff className="size-4" />
                  </button>
                </div>
              </>
            ) : (
              p.note && <span className="mt-1 animate-pulse text-xs text-zinc-500">{p.note}</span>
            )}
          </div>
        )}
        {p.agent && p.status && !inCall && (
          <button
            className={cx("absolute left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-zinc-200/90 px-3 py-1 text-xs text-zinc-700 backdrop-blur hover:bg-zinc-300 dark:bg-[#34383c]/90 dark:text-zinc-300 dark:hover:bg-[#44484c]", p.note ? "top-[7.25rem]" : "top-[5.75rem]")}
            onClick={p.status.onClick}
          >
            <SquareTerminal className="size-3.5" /> {p.status.label}
          </button>
        )}
        <div className="relative flex items-center gap-2">
          {p.voiceCall?.available && !inCall && (
            <button
              className={round}
              onClick={p.voiceCall.onStart}
              aria-label="音声通話を開始"
              title="音声通話を開始"
            >
              <Phone className="size-4.5" />
            </button>
          )}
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
          <div className={cx("mx-auto w-full max-w-3xl space-y-4 px-4 pb-8 transition-[padding-top] duration-300", inCall ? "pt-60" : "pt-32")}>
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
                  {p.compaction?.startMessageId === m.id && <CompactionDivider summary={p.compaction.summary} />}
                  {time && <div className="py-2 text-center text-xs text-zinc-500">{time}</div>}
                  <div data-message={m.id} className={cx("-mx-2 rounded-2xl px-2 transition-colors duration-700 empty:hidden", marked === m.id && "bg-amber-100/70 dark:bg-amber-500/15")}>
                    <MessageView m={m} calls={calls.get(m.id)} model={m.meta.modelId ? modelsById.get(m.meta.modelId) : undefined} />
                  </div>
                </Fragment>
              );
            })}
            {liveTranscript && <LiveVoiceTranscript text={liveTranscript} />}
            {p.running && p.compacting && <CompactingNote />}
            {p.running && (
              <DraftView
                draft={p.draft}
                toolRunning={toolRunning}
                voice={inCall || Boolean(p.messages.findLast((m) => m.role === "user")?.meta.voice)}
              />
            )}
            {p.tail}
            {requested.map((a) => (
              <ToolCard key={a.id} call={{ callId: a.callId, name: a.tool, args: a.args, status: "running", pending: a }} />
            ))}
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
                {!next ? p.elsewhere!.label : waiting.length ? `承認待ちです${waiting.length > 1 ? `（${waiting.length} 件）` : ""}。${waiting.every((a) => a.source) ? "許可か拒否を選んでください" : "許可か拒否を選ぶか、質問してください"}` : `「${asked[0]!.from}」が返事を待っています${asked.length > 1 ? `（ほか ${asked.length - 1} 件）` : ""}`}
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
