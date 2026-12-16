import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Brain, Check, ChevronRight, Copy, Loader2, Wrench } from "lucide-react";
import type { ChatMessage } from "../lib/api";
import { AgentMessage, SentToAgent } from "../bots/AgentCards";
import type { Draft, ToolActivity } from "./useRunView";
import { cx } from "../components/ui";

type Part = ChatMessage["parts"][number];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{ a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" /> }}
      >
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

const textOf = (parts: Part[]) => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n\n");

function UserMessage({ m }: { m: ChatMessage }) {
  const images = m.parts.filter((p): p is Extract<Part, { type: "image" }> => p.type === "image");
  return (
    <div className="group flex flex-col items-end gap-2">
      {images.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {images.map((img, i) => (
            <img key={i} src={`data:${img.mimeType};base64,${img.data}`} alt="" className="max-h-48 rounded-xl border border-zinc-200 dark:border-zinc-800" />
          ))}
        </div>
      )}
      <div className="user-bubble max-w-[85%] rounded-3xl bg-(--accent) px-4 py-2 text-[15px] leading-7 whitespace-pre-wrap text-white [overflow-wrap:anywhere]">{textOf(m.parts)}</div>
    </div>
  );
}

const bubble = "w-fit max-w-[92%] rounded-3xl bg-zinc-100 px-4 py-2.5 sm:max-w-[85%] dark:bg-[#252525]";

function AssistantMessage({ m }: { m: ChatMessage }) {
  const thinking = m.parts.flatMap((p) => (p.type === "thinking" ? [p.text] : [])).join("\n");
  const text = textOf(m.parts);
  const calls = m.parts.filter((p): p is Extract<Part, { type: "toolCall" }> => p.type === "toolCall");
  const usage = m.meta.usage;
  return (
    <div className="group">
      <Thinking text={thinking} />
      {text && (
        <div className={bubble}>
          <Markdown text={text} />
        </div>
      )}
      {calls.map((c) =>
        c.name === "message_agent" ? (
          <SentToAgent key={c.callId} args={c.args} />
        ) : (
        <div key={c.callId} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1 text-[13px] text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
          <Wrench className="size-3.5" /> {c.name}
        </div>
        ),
      )}
      {m.meta.error && m.meta.stopReason !== "aborted" && (
        <div className="mt-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {m.meta.error}
        </div>
      )}
      {m.meta.stopReason === "aborted" && <div className="mt-2 text-xs text-zinc-500">（中断しました）</div>}
      <div className="mt-0.5 flex items-center gap-2 pl-2 text-xs text-zinc-400 transition-opacity pointer-fine:opacity-0 group-hover:opacity-100">
        {text && <CopyButton text={text} />}
        {m.meta.modelId && <span>{m.meta.modelId}</span>}
        {usage && usage.totalTokens > 0 && (
          <span>
            {usage.input.toLocaleString()} → {usage.output.toLocaleString()} tok{usage.costUsd > 0 && ` · $${usage.costUsd.toFixed(4)}`}
          </span>
        )}
      </div>
    </div>
  );
}

function ToolResultMessage({ m }: { m: ChatMessage }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {m.parts.map((p, i) =>
        p.type === "toolResult" && (p.name !== "message_agent" || p.isError) ? (
          <div key={i} className="text-[13px]">
            <button className="inline-flex items-center gap-1.5 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" onClick={() => setOpen((o) => !o)}>
              <Wrench className="size-3.5" /> {p.name === "message_agent" ? "上のメッセージは送信されていません" : `${p.name} の結果`}
              {p.isError && p.name !== "message_agent" && <span className="text-red-500">（エラー）</span>}
              <ChevronRight className={cx("size-3.5 transition-transform", open && "rotate-90")} />
            </button>
            {open && (
              <pre className="mt-1 max-h-64 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap dark:bg-zinc-900">{textOf(p.content)}</pre>
            )}
          </div>
        ) : null,
      )}
    </>
  );
}

export const MessageView = memo(function MessageView({ m }: { m: ChatMessage }) {
  if (m.role === "user" && m.author?.type === "agent") return <AgentMessage author={m.author} text={textOf(m.parts)} />;
  if (m.role === "user") return <UserMessage m={m} />;
  if (m.role === "tool") return <ToolResultMessage m={m} />;
  return <AssistantMessage m={m} />;
});

export function DraftView({ draft, tools }: { draft: Draft | null; tools: ToolActivity[] }) {
  const thinkingOnly = !!draft && !draft.text && !!draft.thinking;
  return (
    <div>
      {draft && <Thinking text={draft.thinking} streaming={thinkingOnly} />}
      {draft?.text ? (
        <div className={bubble}>
          <Markdown text={draft.text} />
        </div>
      ) : (
        !thinkingOnly && (
          <div className={cx(bubble, "flex items-center gap-1 !py-4")}>
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-1.5 animate-bounce rounded-full bg-zinc-400" style={{ animationDelay: `${i * 120}ms` }} />
            ))}
          </div>
        )
      )}
      {tools.map((t) => (
        <div key={t.callId} className="mt-2 flex items-center gap-1.5 text-[13px] text-zinc-500">
          {t.done ? <Check className={cx("size-3.5", t.isError && "text-red-500")} /> : <Loader2 className="size-3.5 animate-spin" />}
          {t.name === "message_agent" ? "Bot にメッセージを送信" : t.name}
        </div>
      ))}
    </div>
  );
}
