import { useState } from "react";
import { ArrowDownLeft, ArrowUpRight, ChevronRight } from "lucide-react";
import { Avatar } from "../components/Avatar";
import type { AgentProfile, ChatMessage } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";
import { Markdown } from "../chat/Messages";

/** Bot 同士のやりとり。人の発言と見分けられるように、カードにする */
function Card({ bot, title, text, outgoing }: { bot?: AgentProfile; title: string; text: string; outgoing?: boolean }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 160 || text.split("\n").length > 4;
  const Icon = outgoing ? ArrowUpRight : ArrowDownLeft;
  return (
    <div className="my-2 max-w-[85%] rounded-3xl border border-dashed border-zinc-300 px-4 py-3 text-sm dark:border-zinc-700">
      <div className="flex items-center gap-1.5 text-[13px] font-medium text-zinc-600 dark:text-zinc-400">
        <Icon className="size-3.5 shrink-0" />
        {bot && <Avatar agent={bot} className="size-5 text-[10px]" />}
        <span className="min-w-0 truncate">{title}</span>
        {bot && (
          <button className="ml-auto shrink-0 pl-2 text-xs font-normal text-blue-600 hover:underline dark:text-blue-400" onClick={() => navigate(`/b/${encodeURIComponent(bot.id)}`)}>
            会話を開く
          </button>
        )}
      </div>
      <div className={cx("mt-1", long && !open && "max-h-28 overflow-hidden [mask-image:linear-gradient(black_60%,transparent)]")}>
        <Markdown text={text} />
      </div>
      {long && (
        <button className="mt-1 inline-flex items-center gap-0.5 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" onClick={() => setOpen((o) => !o)}>
          {open ? "閉じる" : "すべて表示"} <ChevronRight className={cx("size-3 transition-transform", open && "rotate-90")} />
        </button>
      )}
    </div>
  );
}

export function AgentMessage({ author, text }: { author: Extract<NonNullable<ChatMessage["author"]>, { type: "agent" }>; text: string }) {
  const { bots } = useApp();
  const bot = bots.find((b) => b.id === author.agentId);
  const kind = author.reply ? "返信" : author.expectsReply === false ? "連絡" : "依頼";
  return <Card bot={bot} title={`${bot?.name ?? author.name} からの${kind}`} text={text} />;
}

/** 外のサーバーからの知らせと、予定 */
export const EventMessage = ({ author, text }: { author: Extract<NonNullable<ChatMessage["author"]>, { type: "event" }>; text: string }) => (
  <Card title={author.scheduleId ? `予定「${author.name}」` : `「${author.name}」からの知らせ`} text={text} />
);

export function SentToAgent({ args }: { args: unknown }) {
  const { bots } = useApp();
  const a = (args ?? {}) as { target?: string; message?: string; expects_reply?: boolean };
  const want = String(a.target ?? "").trim().replace(/^@/, "").toLowerCase();
  const bot = bots.find((b) => b.id.toLowerCase() === want) ?? bots.find((b) => b.name.toLowerCase() === want);
  return <Card outgoing bot={bot} title={`${bot?.name ?? a.target ?? "Bot"} に${a.expects_reply === false ? "連絡" : "依頼"}`} text={String(a.message ?? "")} />;
}
