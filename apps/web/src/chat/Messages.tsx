import { type ComponentProps, Fragment, memo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Brain, Check, ChevronRight, Copy, Loader2, Mic, Phone, PhoneOff } from "lucide-react";
import type { ChatMessage, ModelConfig } from "../lib/api";
import { durationJa, replyText, textOfParts, thinkingLabel, usageText } from "@karakuri/client";
import { AgentMessage, EventMessage, SentToAgent } from "../bots/AgentCards";
import { SavedSchedule } from "../bots/SchedulesPanel";
import { AppView, ToolCard } from "./ToolCard";
import { ToolFiles } from "./ToolFiles";
import type { ToolCallView } from "@karakuri/client";
import type { Draft } from "@karakuri/client";
import { MessageCardView, PartsBlocks } from "../components/PartsView";
import { cx } from "../components/ui";

type Part = ChatMessage["parts"][number];

/** コードの枠。右上のボタンで中身をコピーできる */
function CodeBlock(props: ComponentProps<"pre">) {
  const ref = useRef<HTMLPreElement>(null);
  const [done, setDone] = useState(false);
  return (
    <div className="relative">
      <pre ref={ref} {...props} style={{ paddingRight: 48 }} />
      <button
        type="button"
        className="absolute top-2 right-2 rounded-md bg-zinc-800 p-2 text-zinc-300 hover:bg-zinc-700 hover:text-white"
        title="コピー"
        aria-label="コードをコピー"
        onClick={async () => {
          await navigator.clipboard.writeText((ref.current?.textContent ?? "").replace(/\n$/, ""));
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

// 描くたびに作り直すと、返信が届くたびに枠が作り直される
const MARKDOWN_PARTS: Components = {
  a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
  pre: ({ node: _n, ...props }) => <CodeBlock {...props} />,
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_PARTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

function Thinking({ text, streaming }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="mb-3">
      <button
        className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
        onClick={() => setOpen((o) => !o)}
      >
        {streaming ? <Loader2 className="size-3.5 animate-spin" /> : <Brain className="size-3.5" />}
        {streaming ? "考えています…" : "思考の過程"}
        <ChevronRight className={cx("size-3.5 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="mt-1 whitespace-pre-wrap border-l-2 border-zinc-200 pl-3 text-[13px] leading-6 text-zinc-500 dark:border-zinc-800">{text}</div>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
      title="コピー"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

const textOf = (parts: Part[]) => textOfParts(parts);

function CallMarkerMessage({ m }: { m: ChatMessage }) {
  const call = m.meta.call;
  if (!call) return null;
  const time = new Date(m.createdAt).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
  const started = call.event === "started";
  return (
    <div className="flex justify-center py-1.5">
      <div className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-3.5 py-1 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400">
        {started ? (
          <>
            <Phone className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>音声通話を開始 · {time}</span>
          </>
        ) : (
          <>
            <PhoneOff className="size-3.5 text-zinc-400" />
            <span>音声通話を終了 · {durationJa(call.durationSeconds)}</span>
          </>
        )}
      </div>
    </div>
  );
}

/** 吹き出しの下の角に重ねる */
function Reactions({ m, className }: { m: ChatMessage; className: string }) {
  if (!m.meta.reactions?.length) return null;
  return (
    <div className={cx("relative z-10 w-fit rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-sm leading-5 dark:border-zinc-700 dark:bg-zinc-900", className)} role="img" aria-label={`リアクション：${m.meta.reactions.join(" ")}`}>
      {m.meta.reactions.join(" ")}
    </div>
  );
}

function UserMessage({ m }: { m: ChatMessage }) {
  const images = m.parts.filter((p): p is Extract<Part, { type: "image" }> => p.type === "image");
  const ch = m.author?.type === "channel" ? m.author : undefined;
  return (
    <div className="group flex flex-col items-end gap-2">
      {ch && (
        <div className="pr-2 text-xs text-zinc-500">
          {ch.name}
          {ch.senderName ? ` · ${ch.senderName}` : ""} から
        </div>
      )}
      {images.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {images.map((img, i) => (
            <img key={i} src={`data:${img.mimeType};base64,${img.data}`} alt="" className="max-h-48 rounded-xl border border-zinc-200 dark:border-zinc-800" />
          ))}
        </div>
      )}
      <div className="user-bubble max-w-[85%] rounded-3xl bg-(--accent) px-4 py-2 text-[15px] leading-7 whitespace-pre-wrap text-white [overflow-wrap:anywhere]">
        {m.meta.voice && <Mic className="mr-1.5 -mt-0.5 inline size-3.5 opacity-80" aria-label="音声入力" />}
        {textOf(m.parts)}
      </div>
      <Reactions m={m} className="-mt-4 mr-3" />
    </div>
  );
}

export function LiveVoiceTranscript({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="user-bubble max-w-[85%] rounded-3xl bg-(--accent) px-4 py-2 text-[15px] leading-7 whitespace-pre-wrap text-white opacity-75 [overflow-wrap:anywhere]">
        <Mic className="mr-1.5 -mt-0.5 inline size-3.5 animate-pulse" />
        {text}
      </div>
      <span className="pr-2 text-xs text-zinc-400">聞き取り中…</span>
    </div>
  );
}

/** プラグインが出した、システムのお知らせ。カードがあれば、文字の代わりに出す */
function NoticeMessage({ m }: { m: ChatMessage }) {
  if (m.meta.card) return <MessageCardView messageId={m.id} card={m.meta.card} bare />;
  return (
    <div className="max-w-[92%] px-4 py-1 text-[11px] leading-4 whitespace-pre-wrap text-zinc-400 [overflow-wrap:anywhere] sm:max-w-[85%] dark:text-zinc-500">{textOf(m.parts)}</div>
  );
}

const bubble = "w-fit max-w-[92%] rounded-3xl bg-zinc-100 px-4 py-2.5 sm:max-w-[85%] dark:bg-[#252525]";

function AssistantMessage({ m, calls, model }: { m: ChatMessage; calls?: ToolCallView[]; model?: ModelConfig }) {
  const thinking = m.parts.flatMap((p) => (p.type === "thinking" ? [p.text] : [])).join("\n");
  const text = replyText(textOf(m.parts), Boolean(m.meta.voice));
  const usage = usageText(m.meta.usage);
  return (
    <div className="group">
      <Thinking text={thinking} />
      {text && (
        <div className={bubble}>
          <Markdown text={text} />
        </div>
      )}
      {m.meta.card && <MessageCardView messageId={m.id} card={m.meta.card} />}
      <Reactions m={m} className="-mt-2 ml-3" />
      {calls && <ToolCalls calls={calls} />}
      {m.meta.error && m.meta.stopReason !== "aborted" && (
        <div className="mt-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {m.meta.error}
        </div>
      )}
      {m.meta.stopReason === "aborted" && <div className="mt-2 text-xs text-zinc-500">（中断しました）</div>}
      <div className="mt-0.5 flex items-center gap-2 pl-2 text-xs text-zinc-400 transition-opacity pointer-fine:opacity-0 group-hover:opacity-100">
        {text && <CopyButton text={text} />}
        {m.meta.modelId && (
          <span>
            {m.meta.modelId}
            {m.meta.thinkingLevel && m.meta.thinkingLevel !== "off" && ` · 思考 ${thinkingLabel(model, m.meta.thinkingLevel)}`}
          </span>
        )}
        {usage && <span>{usage}</span>}
      </div>
    </div>
  );
}

function ToolCalls({ calls }: { calls: ToolCallView[] }) {
  return calls.map((c, i) =>
    c.name !== "message_agent" ? (
      <Fragment key={i}>
        <ToolCard call={c} />
        {c.appId && <AppView id={c.appId} />}
        {c.ui && (
          <div className="my-2 rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
            <PartsBlocks page={c.ui} />
          </div>
        )}
        {c.files && c.files.length > 0 && <ToolFiles files={c.files} />}
        {c.name === "save_schedule" && c.status === "done" && c.content && <SavedSchedule result={textOf(c.content)} />}
      </Fragment>
    ) : (
      <Fragment key={i}>
        {c.args !== undefined && <SentToAgent args={c.args} />}
        {c.status === "error" && <ToolCard call={{ ...c, args: undefined }} title="送信されていません" />}
      </Fragment>
    ),
  );
}

export const MessageView = memo(function MessageView({ m, calls, model }: { m: ChatMessage; calls?: ToolCallView[]; model?: ModelConfig }) {
  if (m.meta.call) return <CallMarkerMessage m={m} />;
  if (m.meta.silent) return null;
  if (m.meta.notice) return <NoticeMessage m={m} />;
  if (m.role === "user" && m.author?.type === "event") return <EventMessage author={m.author} text={textOf(m.parts)} />;
  if (m.role === "user" && m.author?.type === "agent") return <AgentMessage author={m.author} text={textOf(m.parts)} />;
  if (m.role === "user") return <UserMessage m={m} />;
  if (m.role === "tool") return calls ? <ToolCalls calls={calls} /> : null; // 普段は呼び出しの側に出す
  return <AssistantMessage m={m} calls={calls} model={model} />;
});

/** 道具の実行中は、カードが動いているので「…」を出さない */
export function DraftView({ draft, toolRunning, voice = false }: { draft: Draft | null; toolRunning: boolean; voice?: boolean }) {
  const displayText = draft ? replyText(draft.text, voice, true) : "";
  const thinkingOnly = !!draft && !displayText && !!draft.thinking;
  return (
    <div>
      {draft && <Thinking text={draft.thinking} streaming={thinkingOnly} />}
      {displayText ? (
        <div className={bubble}>
          <Markdown text={displayText} />
        </div>
      ) : (
        !thinkingOnly &&
        (draft || !toolRunning) && (
          <div className={cx(bubble, "flex items-center gap-1 !py-4")}>
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-1.5 animate-bounce rounded-full bg-zinc-400" style={{ animationDelay: `${i * 120}ms` }} />
            ))}
          </div>
        )
      )}
    </div>
  );
}

/** ここより前を要約に置き換えた境目。押すと要約が見られる（チャットの compact） */
export function CompactionDivider({ summary }: { summary: string }) {
  return (
    <details className="group py-2 text-xs text-zinc-500">
      <summary className="flex cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
        <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-700" />
        <span className="shrink-0 group-open:hidden">ここより前は要約して渡しています（押すと要約を表示）</span>
        <span className="hidden shrink-0 group-open:inline">要約を閉じる</span>
        <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-700" />
      </summary>
      <div className="mt-2 rounded-xl bg-zinc-100 px-3 py-2 text-[13px] text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300">
        <Markdown text={summary} />
      </div>
    </details>
  );
}

/** 会話が長くなったので、古い部分を要約している */
export function CompactingNote() {
  return <div className="animate-pulse py-1 text-center text-xs text-zinc-500">会話が長くなったため、ここまでを要約しています…</div>;
}
