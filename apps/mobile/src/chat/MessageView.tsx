// 会話の 1 件
import { ArrowDownLeft, ArrowUpRight, Brain, Check, ChevronRight, Copy, Mic, Phone, PhoneOff, TriangleAlert } from "lucide-react-native";
import { memo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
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
import { Markdown } from "../ui/Markdown";
import { Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";
import { useVoice } from "../voice/VoiceCall";
import { ToolCardView } from "./ToolCardView";

function Thinking({ text, streaming }: { text: string; streaming?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <View>
      <Pressable onPress={() => setOpen((o) => !o)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Brain size={14} color={t.muted} />
          <Muted>{streaming ? "考えています…" : "思考の過程"}</Muted>
          <ChevronRight size={14} color={t.muted} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        </View>
      </Pressable>
      {open && <Text style={[s.thinking, { color: t.muted, borderColor: t.border }]}>{text}</Text>}
    </View>
  );
}

function CopyButton({ text }: { text: string }) {
  const t = useTheme();
  const [done, setDone] = useState(false);
  return (
    <Pressable
      accessibilityLabel="コピー"
      hitSlop={8}
      style={({ pressed }) => [s.iconButton, pressed && { backgroundColor: t.hover }]}
      onPress={async () => {
        await Clipboard.setStringAsync(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check size={14} color={t.placeholder} /> : <Copy size={14} color={t.placeholder} />}
    </Pressable>
  );
}

/** Bot 同士のやりとり。人の発言と見分けられるように、カードにする */
function AgentCard({ bot, title, text, outgoing }: { bot?: BotView; title: string; text: string; outgoing?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const long = isLongText(text);
  const Icon = outgoing ? ArrowUpRight : ArrowDownLeft;
  return (
    <View style={[s.agent, { borderColor: t.border }]}>
      <View style={s.agentHead}>
        <Icon size={14} color={t.muted} />
        {bot && <Avatar agent={bot} size={20} />}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, fontWeight: "500", color: t.muted }}>
          {title}
        </Text>
        {bot && (
          <Pressable style={{ marginLeft: "auto", paddingLeft: 8 }} hitSlop={8} onPress={() => router.push(`/b/${encodeURIComponent(bot.id)}`)}>
            <Text style={{ fontSize: 12, color: t.link }}>会話を開く</Text>
          </Pressable>
        )}
      </View>
      <View style={long && !open ? s.folded : undefined}>
        <Markdown text={text} />
      </View>
      {long && (
        <Pressable onPress={() => setOpen((o) => !o)} style={s.more} hitSlop={6}>
          <Text style={{ fontSize: 12, color: t.muted }}>{open ? "閉じる" : "すべて表示"}</Text>
          <ChevronRight size={12} color={t.muted} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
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
  const t = useTheme();
  const call = m.meta.call!;
  const started = call.event === "started";
  const time = new Date(m.createdAt).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
  return (
    <View style={s.center}>
      <View style={[s.marker, { borderColor: t.cardBorder, backgroundColor: t.side }]}>
        {started ? <Phone size={14} color={t.success} /> : <PhoneOff size={14} color={t.placeholder} />}
        <Text style={{ fontSize: 12, color: t.muted }}>{started ? `音声通話を開始 · ${time}` : `音声通話を終了 · ${durationJa(call.durationSeconds)}`}</Text>
      </View>
    </View>
  );
}

function ToolCalls({ calls }: { calls: ToolCallView[] }) {
  return calls.map((c) =>
    c.name !== "message_agent" ? (
      <View key={c.callId} style={s.gap}>
        <ToolCardView call={c} />
        {c.name === "save_schedule" && c.status === "done" && c.content ? <SavedSchedule result={textOfParts(c.content)} /> : null}
      </View>
    ) : (
      <View key={c.callId} style={s.gap}>
        {c.args !== undefined && <SentToAgent args={c.args} />}
        {c.status === "error" && <ToolCardView call={{ ...c, args: undefined }} title="送信されていません" />}
      </View>
    ),
  );
}

function AssistantMessage({ m, calls }: { m: ChatMessage; calls?: ToolCallView[] }) {
  const t = useTheme();
  const { models } = useApp();
  const model = m.meta.modelId ? models.find((x) => x.id === m.meta.modelId) : undefined;
  const thinking = m.parts.flatMap((p) => (p.type === "thinking" ? [p.text] : [])).join("\n");
  const text = replyText(textOfParts(m.parts), Boolean(m.meta.voice));
  const images = m.parts.flatMap((p) => (p.type === "image" ? [p] : []));
  const usage = usageText(m.meta.usage);
  const aborted = m.meta.stopReason === "aborted";
  return (
    <View style={s.gap}>
      <Thinking text={thinking} />
      {text ? <Markdown text={text} /> : null}
      {images.map((p, i) => (
        <Image key={i} source={{ uri: `data:${p.mimeType};base64,${p.data}` }} style={s.image} resizeMode="contain" />
      ))}
      {calls && <ToolCalls calls={calls} />}
      {m.meta.error && !aborted ? (
        <View style={[s.error, { backgroundColor: t.tones.red.bg }]}>
          <TriangleAlert size={16} color={t.tones.red.fg} style={{ marginTop: 2 }} />
          <Text selectable style={{ flex: 1, fontSize: 14, color: t.tones.red.fg }}>
            {m.meta.error}
          </Text>
        </View>
      ) : null}
      {aborted ? <Text style={{ fontSize: 12, color: t.muted }}>（中断しました）</Text> : null}
      {text || m.meta.modelId || usage ? (
        <View style={s.footer}>
          {text ? <CopyButton text={text} /> : null}
          {m.meta.modelId ? (
            <Text style={s.foot}>
              {m.meta.modelId}
              {m.meta.thinkingLevel && m.meta.thinkingLevel !== "off" ? ` · 思考 ${thinkingLabel(model, m.meta.thinkingLevel)}` : ""}
            </Text>
          ) : null}
          {usage ? <Text style={s.foot}>{usage}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function UserMessage({ m, accent }: { m: ChatMessage; accent: string }) {
  const t = useTheme();
  const ch = m.author?.type === "channel" ? m.author : undefined;
  const text = textOfParts(m.parts);
  const images = m.parts.flatMap((p) => (p.type === "image" ? [p] : []));
  return (
    <View style={s.userWrap}>
      {ch && (
        <Text style={{ paddingRight: 8, fontSize: 12, color: t.muted }}>
          {ch.name}
          {ch.senderName ? ` · ${ch.senderName}` : ""} から
        </Text>
      )}
      {images.map((im, i) => (
        <Image key={i} source={{ uri: `data:${im.mimeType};base64,${im.data}` }} style={s.userImage} />
      ))}
      {text ? (
        <View style={[s.user, { backgroundColor: accent }]}>
          {m.meta.voice ? <Mic size={14} color="rgba(255,255,255,0.8)" style={{ marginTop: 4 }} accessibilityLabel="音声入力" /> : null}
          <Text selectable style={s.userText}>
            {text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export const MessageView = memo(function MessageView({ message: m, calls, accent }: { message: ChatMessage; calls?: ToolCallView[]; accent: string }) {
  if (m.meta.call) return <CallMarker m={m} />;
  if (m.role === "user" && m.author?.type === "event") return <AgentCard title={eventMessageTitle(m.author)} text={textOfParts(m.parts)} />;
  if (m.role === "user" && m.author?.type === "agent") return <AgentMessage author={m.author} text={textOfParts(m.parts)} />;
  if (m.role === "user") return <UserMessage m={m} accent={accent} />;
  if (m.role === "tool") return calls?.length ? <View style={s.gap}><ToolCalls calls={calls} /></View> : null; // 普段は呼び出しの側に出す
  return <AssistantMessage m={m} calls={calls} />;
});

/** 音声の返答かどうかを渡さないときは、通話中かどうかで決める */
export function DraftView({ draft, voice }: { draft: Draft; voice?: boolean }) {
  const inCall = useVoice().status !== "idle";
  const text = replyText(draft.text, voice ?? inCall, true);
  return (
    <View style={s.gap}>
      <Thinking text={draft.thinking} streaming={!text} />
      {text ? <Markdown text={text} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  gap: { gap: 10 },
  center: { alignItems: "center", paddingVertical: 6 },
  marker: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 4 },
  thinking: { borderLeftWidth: 2, paddingLeft: 10, marginTop: 4, fontSize: 13, lineHeight: 20 },
  agent: { maxWidth: "92%", alignSelf: "flex-start", borderWidth: 1, borderStyle: "dashed", borderRadius: 24, paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  agentHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  folded: { maxHeight: 112, overflow: "hidden" },
  more: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start" },
  error: { flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  footer: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: -4 },
  foot: { fontSize: 12, color: "#a1a1aa" },
  iconButton: { borderRadius: 6, padding: 6 },
  userWrap: { alignItems: "flex-end", gap: 6 },
  user: { flexDirection: "row", alignItems: "flex-start", gap: 6, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, maxWidth: "85%" },
  userText: { flexShrink: 1, color: "#fff", fontSize: 15, lineHeight: 22 },
  userImage: { width: 160, height: 160, borderRadius: 12 },
  image: { width: "100%", aspectRatio: 1, borderRadius: 10 },
});
