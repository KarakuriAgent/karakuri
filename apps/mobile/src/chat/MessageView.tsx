// 会話の 1 件。Web の chat/Messages.tsx と bots/AgentCards.tsx の見た目を移したもの
import { ArrowDownLeft, ArrowUpRight, Brain, Check, ChevronRight, Copy, Mic, Phone, PhoneOff, TriangleAlert } from "lucide-react-native";
import { memo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import {
  agentMessageTitle,
  durationJa,
  eventMessageTitle,
  isLongText,
  replyText,
  sentToAgent,
  textOfParts,
  thinkingLabel,
  usageText,
  type BotView,
  type ChatMessage,
  type Draft,
  type ToolCallView,
} from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { SavedSchedule } from "../bots/SchedulesPanel";
import { Avatar } from "../ui/Avatar";
import { MessageCardView } from "../plugins/PartsView";
import { Markdown } from "../ui/Markdown";
import { useVoice } from "../voice/VoiceCall";
import { Dots, Fade, Pulse, Spinner, useLook } from "./look";
import { ToolCardView } from "./ToolCardView";

function Thinking({ text, streaming }: { text: string; streaming?: boolean }) {
  const l = useLook();
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <View style={{ marginBottom: 12, alignItems: "flex-start" }}>
      <Pressable onPress={() => setOpen((o) => !o)} style={({ pressed }) => [s.thinkingButton, pressed && { backgroundColor: l.hover }]}>
        {streaming ? <Spinner size={14} color={l.muted} /> : <Brain size={14} color={l.muted} />}
        <Text style={{ fontSize: 13, color: l.muted }}>{streaming ? "考えています…" : "思考の過程"}</Text>
        <ChevronRight size={14} color={l.muted} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
      </Pressable>
      {open && <Text style={[s.thinking, { color: l.muted, borderColor: l.line }]}>{text}</Text>}
    </View>
  );
}

function CopyButton({ text }: { text: string }) {
  const l = useLook();
  const [done, setDone] = useState(false);
  return (
    <Pressable
      accessibilityLabel="コピー"
      hitSlop={8}
      style={({ pressed }) => [s.iconButton, pressed && { backgroundColor: l.hover }]}
      onPress={async () => {
        await Clipboard.setStringAsync(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check size={14} color={l.faint} /> : <Copy size={14} color={l.faint} />}
    </Pressable>
  );
}

/** Bot 同士のやりとり。人の発言と見分けられるように、点線のカードにする */
function AgentCard({ bot, title, text, outgoing }: { bot?: BotView; title: string; text: string; outgoing?: boolean }) {
  const l = useLook();
  const [open, setOpen] = useState(false);
  const long = isLongText(text);
  const Icon = outgoing ? ArrowUpRight : ArrowDownLeft;
  return (
    <View style={[s.agent, { borderColor: l.dashed }]}>
      <View style={s.agentHead}>
        <Icon size={14} color={l.sub} />
        {bot && <Avatar agent={bot} size={20} />}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, fontWeight: "500", color: l.sub }}>
          {title}
        </Text>
        {bot && (
          <Pressable style={{ marginLeft: "auto", paddingLeft: 8 }} hitSlop={8} onPress={() => router.push(`/b/${encodeURIComponent(bot.id)}`)}>
            <Text style={{ fontSize: 12, color: l.link }}>会話を開く</Text>
          </Pressable>
        )}
      </View>
      <View style={[{ marginTop: 4 }, long && !open && s.folded]}>
        <Markdown text={text} />
        {/* mask-image: linear-gradient(black 60%, transparent) */}
        {long && !open ? <Fade color={l.bg} stops={[[0, 0], [0.6, 0], [1, 1]]} /> : null}
      </View>
      {long && (
        <Pressable onPress={() => setOpen((o) => !o)} style={s.more} hitSlop={6}>
          <Text style={{ fontSize: 12, color: l.muted }}>{open ? "閉じる" : "すべて表示"}</Text>
          <ChevronRight size={12} color={l.muted} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        </Pressable>
      )}
    </View>
  );
}

function AgentMessage({ author, text }: { author: Extract<NonNullable<ChatMessage["author"]>, { type: "agent" }>; text: string }) {
  const { bots } = useApp();
  const bot = bots.find((b) => b.id === author.agentId);
  return <AgentCard bot={bot} title={agentMessageTitle(author, bot)} text={text} />;
}

function SentToAgent({ args }: { args: unknown }) {
  const { bots } = useApp();
  const { bot, title, text } = sentToAgent(args, bots);
  return <AgentCard outgoing bot={bot} title={title} text={text} />;
}

function CallMarker({ m }: { m: ChatMessage }) {
  const l = useLook();
  const call = m.meta.call!;
  const started = call.event === "started";
  const time = new Date(m.createdAt).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
  return (
    <View style={s.center}>
      <View style={[s.marker, { borderColor: l.line, backgroundColor: l.marker }]}>
        {started ? <Phone size={14} color={l.green} /> : <PhoneOff size={14} color={l.faint} />}
        <Text style={{ fontSize: 12, color: l.sub }}>{started ? `音声通話を開始 · ${time}` : `音声通話を終了 · ${durationJa(call.durationSeconds)}`}</Text>
      </View>
    </View>
  );
}

/** プラグインが出した、システムのお知らせ。カードがあれば、文字の代わりに出す */
function NoticeMessage({ m }: { m: ChatMessage }) {
  const l = useLook();
  if (m.meta.card) return <MessageCardView messageId={m.id} card={m.meta.card} bare />;
  return (
    <Text style={[s.notice, { color: l.faint }]}>{textOfParts(m.parts)}</Text>
  );
}

function ToolCalls({ calls }: { calls: ToolCallView[] }) {
  return calls.map((c) =>
    c.name !== "message_agent" ? (
      <View key={c.callId}>
        <ToolCardView call={c} />
        {c.name === "save_schedule" && c.status === "done" && c.content ? <SavedSchedule result={textOfParts(c.content)} /> : null}
      </View>
    ) : (
      <View key={c.callId}>
        {c.args !== undefined && <SentToAgent args={c.args} />}
        {c.status === "error" && <ToolCardView call={{ ...c, args: undefined }} title="送信されていません" />}
      </View>
    ),
  );
}

function AssistantMessage({ m, calls }: { m: ChatMessage; calls?: ToolCallView[] }) {
  const l = useLook();
  const { models } = useApp();
  const model = m.meta.modelId ? models.find((x) => x.id === m.meta.modelId) : undefined;
  const thinking = m.parts.flatMap((p) => (p.type === "thinking" ? [p.text] : [])).join("\n");
  const text = replyText(textOfParts(m.parts), Boolean(m.meta.voice));
  const images = m.parts.flatMap((p) => (p.type === "image" ? [p] : []));
  const usage = usageText(m.meta.usage);
  const aborted = m.meta.stopReason === "aborted";
  return (
    <View>
      <Thinking text={thinking} />
      {text ? (
        <View style={[s.bubble, { backgroundColor: l.bubble }]}>
          <Markdown text={text} />
        </View>
      ) : null}
      {images.map((p, i) => (
        <Image key={i} source={{ uri: `data:${p.mimeType};base64,${p.data}` }} style={s.image} resizeMode="contain" />
      ))}
      {m.meta.card ? <MessageCardView messageId={m.id} card={m.meta.card} /> : null}
      <Reactions m={m} style={{ alignSelf: "flex-start", marginTop: -8, marginLeft: 12 }} />
      {calls && <ToolCalls calls={calls} />}
      {m.meta.error && !aborted ? (
        <View style={[s.error, { backgroundColor: l.redBox }]}>
          <TriangleAlert size={16} color={l.redText} style={{ marginTop: 2 }} />
          <Text selectable style={{ flex: 1, fontSize: 14, lineHeight: 20, color: l.redText }}>
            {m.meta.error}
          </Text>
        </View>
      ) : null}
      {aborted ? <Text style={{ marginTop: 8, fontSize: 12, color: l.muted }}>（中断しました）</Text> : null}
      {text || m.meta.modelId || usage ? (
        <View style={s.footer}>
          {text ? <CopyButton text={text} /> : null}
          {m.meta.modelId ? (
            <Text style={[s.foot, { color: l.faint }]}>
              {m.meta.modelId}
              {m.meta.thinkingLevel && m.meta.thinkingLevel !== "off" ? ` · 思考 ${thinkingLabel(model, m.meta.thinkingLevel)}` : ""}
            </Text>
          ) : null}
          {usage ? <Text style={[s.foot, { color: l.faint }]}>{usage}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** 吹き出しの下の角に重ねる */
function Reactions({ m, style }: { m: ChatMessage; style: ViewStyle }) {
  const l = useLook();
  if (!m.meta.reactions?.length) return null;
  const text = m.meta.reactions.join(" ");
  return (
    <View style={[s.reactions, { backgroundColor: l.bg, borderColor: l.line }, style]} accessible accessibilityLabel={`リアクション：${text}`}>
      <Text style={{ fontSize: 14, lineHeight: 20, color: l.sub }}>{text}</Text>
    </View>
  );
}

function UserMessage({ m, accent }: { m: ChatMessage; accent: string }) {
  const l = useLook();
  const ch = m.author?.type === "channel" ? m.author : undefined;
  const text = textOfParts(m.parts);
  const images = m.parts.flatMap((p) => (p.type === "image" ? [p] : []));
  return (
    <View style={s.userWrap}>
      {ch && (
        <Text style={{ paddingRight: 8, fontSize: 12, color: l.muted }}>
          {ch.name}
          {ch.senderName ? ` · ${ch.senderName}` : ""} から
        </Text>
      )}
      {images.length > 0 && (
        <View style={s.userImages}>
          {images.map((im, i) => (
            <Image key={i} source={{ uri: `data:${im.mimeType};base64,${im.data}` }} style={[s.userImage, { borderColor: l.line }]} />
          ))}
        </View>
      )}
      {text ? (
        <View style={[s.user, { backgroundColor: accent }]}>
          <Text selectable style={s.userText}>
            {m.meta.voice ? <VoiceMark /> : null}
            {text}
          </Text>
        </View>
      ) : null}
      <Reactions m={m} style={{ marginTop: -16, marginRight: 12 }} />
    </View>
  );
}

/** 文の頭に入れる、音声入力の印 */
const VoiceMark = ({ live }: { live?: boolean }) => (
  <View style={{ paddingRight: 6, transform: [{ translateY: 2 }] }}>
    {live ? (
      <Pulse>
        <Mic size={14} color="#fff" />
      </Pulse>
    ) : (
      <Mic size={14} color="rgba(255,255,255,0.8)" accessibilityLabel="音声入力" />
    )}
  </View>
);

/** 通話で聞き取っている途中の言葉 */
export function LiveVoiceTranscript({ text, accent }: { text: string; accent: string }) {
  const l = useLook();
  if (!text.trim()) return null;
  return (
    <View style={[s.userWrap, { gap: 4 }]}>
      <View style={[s.user, { backgroundColor: accent, opacity: 0.75 }]}>
        <Text style={s.userText}>
          <VoiceMark live />
          {text}
        </Text>
      </View>
      <Text style={{ paddingRight: 8, fontSize: 12, color: l.faint }}>聞き取り中…</Text>
    </View>
  );
}

export const MessageView = memo(function MessageView({ message: m, calls, accent }: { message: ChatMessage; calls?: ToolCallView[]; accent: string }) {
  if (m.meta.call) return <CallMarker m={m} />;
  if (m.meta.notice) return <NoticeMessage m={m} />;
  if (m.role === "user" && m.author?.type === "event") return <AgentCard title={eventMessageTitle(m.author)} text={textOfParts(m.parts)} />;
  if (m.role === "user" && m.author?.type === "agent") return <AgentMessage author={m.author} text={textOfParts(m.parts)} />;
  if (m.role === "user") return <UserMessage m={m} accent={accent} />;
  if (m.role === "tool") return calls?.length ? <ToolCalls calls={calls} /> : null; // 普段は呼び出しの側に出す
  return <AssistantMessage m={m} calls={calls} />;
});

/** 返事を書いている途中。道具の実行中は、カードが動いているので「…」を出さない */
export function DraftView({ draft, toolRunning = false, voice }: { draft: Draft | null; toolRunning?: boolean; voice?: boolean }) {
  const l = useLook();
  const inCall = useVoice().status !== "idle";
  const text = draft ? replyText(draft.text, voice ?? inCall, true) : "";
  const thinkingOnly = !!draft && !text && !!draft.thinking;
  return (
    <View>
      {draft && <Thinking text={draft.thinking} streaming={thinkingOnly} />}
      {text ? (
        <View style={[s.bubble, { backgroundColor: l.bubble }]}>
          <Markdown text={text} />
        </View>
      ) : !thinkingOnly && (draft || !toolRunning) ? (
        <View style={[s.bubble, { backgroundColor: l.bubble, paddingVertical: 16 }]}>
          <Dots color={l.faint} />
        </View>
      ) : null}
    </View>
  );
}

/** ここより前を要約に置き換えた境目。押すと要約が見られる（チャットの compact） */
export function CompactionDivider({ summary }: { summary: string }) {
  const l = useLook();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ paddingVertical: 8 }}>
      <Pressable onPress={() => setOpen((o) => !o)} style={{ flexDirection: "row", alignItems: "center", gap: 12 }} accessibilityRole="button">
        <View style={{ flex: 1, height: 1, backgroundColor: l.line }} />
        <Text style={{ fontSize: 12, color: l.muted }}>{open ? "要約を閉じる" : "ここより前は要約して渡しています"}</Text>
        <View style={{ flex: 1, height: 1, backgroundColor: l.line }} />
      </Pressable>
      {open ? (
        <View style={[s.bubble, { backgroundColor: l.bubble, marginTop: 8, maxWidth: "100%" }]}>
          <Markdown text={summary} />
        </View>
      ) : null}
    </View>
  );
}

/** 会話が長くなったので、古い部分を要約している */
export function CompactingNote() {
  const l = useLook();
  return (
    <Pulse>
      <Text style={{ textAlign: "center", fontSize: 12, color: l.muted, paddingVertical: 4 }}>会話が長くなったため、ここまでを要約しています…</Text>
    </Pulse>
  );
}

const s = StyleSheet.create({
  center: { alignItems: "center", paddingVertical: 6 },
  marker: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 4 },
  notice: { maxWidth: "92%", paddingHorizontal: 16, paddingVertical: 4, fontSize: 11, lineHeight: 16 },
  thinkingButton: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 4 },
  thinking: { marginTop: 4, borderLeftWidth: 2, paddingLeft: 12, fontSize: 13, lineHeight: 24 },
  // max-w-[85%] rounded-3xl border border-dashed px-4 py-3 my-2
  agent: { maxWidth: "85%", alignSelf: "flex-start", marginVertical: 8, borderWidth: 1, borderStyle: "dashed", borderRadius: 24, paddingHorizontal: 16, paddingVertical: 12 },
  agentHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  folded: { maxHeight: 112, overflow: "hidden" },
  more: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", marginTop: 4 },
  // w-fit max-w-[92%] rounded-3xl px-4 py-2.5
  bubble: { alignSelf: "flex-start", maxWidth: "92%", borderRadius: 24, paddingHorizontal: 16, paddingVertical: 10 },
  error: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 8, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  footer: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 2, paddingLeft: 8 },
  foot: { fontSize: 12 },
  iconButton: { borderRadius: 6, padding: 6 },
  reactions: { zIndex: 1, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  userWrap: { alignItems: "flex-end", gap: 8 },
  userImages: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  userImage: { width: 192, height: 192, borderRadius: 12, borderWidth: 1 },
  // max-w-[85%] rounded-3xl px-4 py-2 text-[15px] leading-7
  user: { maxWidth: "85%", borderRadius: 24, paddingHorizontal: 16, paddingVertical: 8 },
  userText: { color: "#fff", fontSize: 15, lineHeight: 28 },
  image: { width: "100%", aspectRatio: 1, borderRadius: 10, marginTop: 8 },
});
