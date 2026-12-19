// 会話の 1 件
import { Brain, ChevronRight } from "lucide-react-native";
import { memo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { stripIrodoriTags } from "@karakuri/core/irodori-tags";
import type { ChatMessage, Draft, ToolCallView } from "@karakuri/client";
import { Markdown } from "../ui/Markdown";
import { Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";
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

function from(m: ChatMessage): string | undefined {
  const a = m.author;
  if (!a || a.type === "user") return undefined;
  if (a.type === "agent") return a.reply ? `${a.name} からの返信` : `${a.name} からの依頼`;
  if (a.type === "channel") return `${a.name}：${a.senderName ?? a.senderId}`;
  return a.scheduleId ? `予定「${a.name}」` : a.name;
}

export const MessageView = memo(function MessageView({ message: m, calls, accent }: { message: ChatMessage; calls?: ToolCallView[]; accent: string }) {
  const t = useTheme();
  if (m.meta.call) {
    return <Muted style={s.center}>{m.meta.call.event === "started" ? "通話を始めました" : `通話を終えました（${Math.round(m.meta.call.durationSeconds / 60)} 分）`}</Muted>;
  }
  if (m.role === "tool") return calls?.length ? <View style={s.gap}>{calls.map((c) => <ToolCardView key={c.callId} call={c} />)}</View> : null;

  if (m.role === "user") {
    const label = from(m);
    const text = m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
    const images = m.parts.flatMap((p) => (p.type === "image" ? [p] : []));
    if (label) {
      return (
        <View style={[s.event, { borderColor: t.border }]}>
          <Muted>{label}</Muted>
          {text ? <Markdown text={text} /> : null}
        </View>
      );
    }
    return (
      <View style={s.userWrap}>
        {images.map((im, i) => (
          <Image key={i} source={{ uri: `data:${im.mimeType};base64,${im.data}` }} style={s.userImage} />
        ))}
        {text ? (
          <View style={[s.user, { backgroundColor: accent }]}>
            <Text selectable style={s.userText}>
              {text}
            </Text>
          </View>
        ) : null}
        {m.meta.voice ? <Muted>音声</Muted> : null}
      </View>
    );
  }

  return (
    <View style={s.gap}>
      {m.parts.map((p, i) =>
        p.type === "thinking" ? (
          <Thinking key={i} text={p.text} />
        ) : p.type === "text" ? (
          <Markdown key={i} text={stripIrodoriTags(p.text)} />
        ) : p.type === "image" ? (
          <Image key={i} source={{ uri: `data:${p.mimeType};base64,${p.data}` }} style={s.image} resizeMode="contain" />
        ) : null,
      )}
      {calls?.map((c) => <ToolCardView key={c.callId} call={c} />)}
      {m.meta.error ? <Text style={{ color: t.danger }}>失敗しました：{m.meta.error}</Text> : null}
    </View>
  );
});

export function DraftView({ draft }: { draft: Draft }) {
  return (
    <View style={s.gap}>
      <Thinking text={draft.thinking} streaming={!draft.text} />
      {draft.text ? <Markdown text={stripIrodoriTags(draft.text, { stripTrailingIncomplete: true })} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  gap: { gap: 10 },
  center: { textAlign: "center" },
  thinking: { borderLeftWidth: 2, paddingLeft: 10, marginTop: 4, fontSize: 13, lineHeight: 20 },
  event: { borderWidth: 1, borderRadius: 12, padding: 10, gap: 6 },
  userWrap: { alignItems: "flex-end", gap: 6 },
  user: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, maxWidth: "85%" },
  userText: { color: "#fff", fontSize: 15, lineHeight: 22 },
  userImage: { width: 160, height: 160, borderRadius: 12 },
  image: { width: "100%", aspectRatio: 1, borderRadius: 10 },
});
