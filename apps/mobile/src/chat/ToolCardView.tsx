// 道具の呼び出しと結果を 1 枚のカードに
import { Check, ChevronRight, Ellipsis, X } from "lucide-react-native";
import { AppFrame } from "../plugins/AppFrame";
import { PartsBlocks } from "../plugins/PartsView";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { argsSummary, commandOf, showArgs, skillOf, type ToolCallView } from "@karakuri/client";
import { useClient } from "@karakuri/client/react";
import { Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./QuestionCard";

const IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const APPROVAL: Record<string, string> = {
  approved: "承認済み",
  denied: "拒否",
  expired: "期限切れ",
  cancelled: "取り消し",
  blocked: "禁止",
  "auto-approved": "AI が許可",
  "auto-denied": "AI が拒否",
};

/** 道具が作った画像。読み込みにはトークンが要る */
function ToolImage({ id }: { id: string }) {
  const { platform } = useClient();
  const headers = platform.auth.headers();
  if (headers instanceof Promise) return null;
  return <Image source={{ uri: `${platform.http.baseUrl}/v1/tool-files/${encodeURIComponent(id)}`, headers }} style={s.image} resizeMode="contain" />;
}

function resultText(call: ToolCallView): string {
  return (call.content ?? []).map((p) => (p.type === "text" ? p.text : p.type === "image" ? "[画像]" : "")).join("\n").trim();
}

export function ToolCardView({ call }: { call: ToolCallView }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const cmd = commandOf(call.name, call.args);
  const skill = skillOf(call.name, call.args);
  const title = cmd ? cmd.command.split("\n")[0] : skill ? `スキル「${skill}」を読む` : call.name;
  const sub = cmd || skill ? undefined : argsSummary(call.args);
  const Icon = call.status === "running" ? null : call.status === "done" ? Check : call.status === "error" ? X : Ellipsis;
  const color = call.status === "error" ? t.danger : call.status === "done" ? t.success : t.muted;
  const text = resultText(call);
  return (
    <View style={{ gap: 8 }}>
      <Pressable onPress={() => setOpen((o) => !o)} style={[s.card, { borderColor: t.border, backgroundColor: t.surface }]}>
        <View style={s.head}>
          {Icon ? <Icon size={15} color={color} /> : <ActivityIndicator size="small" />}
          <View style={{ flex: 1 }}>
            <Text numberOfLines={open ? undefined : 1} style={{ color: t.text, fontFamily: cmd ? "monospace" : undefined, fontSize: 13.5 }}>
              {title}
            </Text>
            {sub ? (
              <Muted style={{ fontSize: 12 }}>
                <Text numberOfLines={1}>{sub}</Text>
              </Muted>
            ) : null}
          </View>
          {call.approval ? <Text style={{ color: t.muted, fontSize: 11 }}>{APPROVAL[call.approval.status] ?? call.approval.status}</Text> : null}
          <ChevronRight size={15} color={t.muted} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        </View>
        {open && (
          <View style={{ gap: 8 }}>
            <Muted>引数</Muted>
            <ScrollView horizontal>
              <Text selectable style={[s.mono, { color: t.text }]}>
                {showArgs(call.args)}
              </Text>
            </ScrollView>
            {call.status === "missing" ? (
              <Muted>結果がありません（止めたか、サーバーが止まりました）</Muted>
            ) : text ? (
              <>
                <Muted>{call.status === "running" ? "途中経過" : "結果"}</Muted>
                <ScrollView style={{ maxHeight: 320 }} nestedScrollEnabled>
                  <Text selectable style={[s.mono, { color: call.status === "error" ? t.danger : t.text }]}>
                    {text}
                  </Text>
                </ScrollView>
                {call.fullOutputId ? <Muted>長い結果の一部です。全文は Web の画面で読めます</Muted> : null}
              </>
            ) : null}
            {call.approval?.note ? <Muted>理由：{call.approval.note}</Muted> : null}
            {call.appId ? <Muted>この道具の画面（MCP Apps）は、アプリではまだ開けません</Muted> : null}
          </View>
        )}
      </Pressable>
      {call.files?.map((f) =>
        IMAGES.has(f.mimeType) ? <ToolImage key={f.id} id={f.id} /> : <Muted key={f.id}>ファイル：{f.name}</Muted>,
      )}
      {call.pending && <ApprovalCard approval={call.pending} />}
      {call.question && <QuestionCard question={call.question} />}
      {call.appId ? <AppFrame id={call.appId} /> : null}
      {call.ui ? (
        <View style={[s.ui, { borderColor: t.cardBorder }]}>
          <PartsBlocks page={call.ui} />
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  mono: { fontFamily: "monospace", fontSize: 12.5, lineHeight: 18 },
  image: { width: "100%", aspectRatio: 1, borderRadius: 10 },
  ui: { borderWidth: 1, borderRadius: 10, padding: 12 },
});
