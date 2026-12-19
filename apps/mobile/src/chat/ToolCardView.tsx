// 道具の呼び出しと結果を 1 枚のカードに
import { Ban, Check, ChevronRight, CircleSlash, Hand, X } from "lucide-react-native";
import { AppFrame } from "../plugins/AppFrame";
import { PartsBlocks } from "../plugins/PartsView";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { argsSummary, commandOf, showArgs, skillOf, textOfParts, type ToolCallView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Hint, mono } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./QuestionCard";
import { ToolFiles } from "./ToolFiles";

const MARKS: Record<NonNullable<ToolCallView["approval"]>["status"], string> = {
  approved: "許可済み",
  denied: "拒否",
  questioned: "質問のため見送り",
  expired: "期限切れ",
  cancelled: "取り消し",
  blocked: "禁止",
  "auto-approved": "自動で許可",
  "auto-denied": "自動で拒否",
};

function Pre({ children, color }: { children: string; color?: string }) {
  const t = useTheme();
  return (
    <ScrollView style={[s.pre, { backgroundColor: t.code }]} nestedScrollEnabled>
      <Text selectable style={[s.mono, { color: color ?? t.text }]}>
        {children}
      </Text>
    </ScrollView>
  );
}

/** 道具の呼び出し 1 回分。実行中・成功・失敗・結果なしを示し、開くと引数と結果を読める */
export function ToolCardView({ call, title }: { call: ToolCallView; title?: string }) {
  const t = useTheme();
  const { api } = useClient();
  const { toolProviders, report } = useApp();
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<string>();
  const [loading, setLoading] = useState(false);
  const { status, pending, approval, question } = call;
  const waiting = !!pending || !!question;
  const label = title ?? (call.name === "read_skill" ? "手順書を読む" : undefined) ?? toolProviders.flatMap((p) => p.tools).find((x) => x.callName === call.name)?.label ?? call.name;
  const text = textOfParts(call.content, "\n");
  const images = (call.content ?? []).flatMap((p) => (p.type === "image" ? [p] : []));
  const args = pending ? pending.args : call.args;
  const hasArgs = !!args && typeof args === "object" && Object.keys(args).length > 0;
  const command = commandOf(call.name, args);
  const refused = status === "error" && !!approval && approval.status !== "approved" && approval.status !== "auto-approved";
  const summary = refused ? approval!.note : status === "error" ? text.trim().split("\n")[0] : status === "missing" ? "結果がありません" : (skillOf(call.name, args) ?? argsSummary(args));
  const amber = t.tones.amber.fg;

  const loadFull = async () => {
    setLoading(true);
    try {
      setFull(await api.toolOutput(call.fullOutputId!));
    } catch (e) {
      report(e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <View style={[s.card, { borderColor: waiting ? t.warn : t.cardBorder }]}>
        <Pressable onPress={() => setOpen((o) => !o)} style={s.head} accessibilityState={{ expanded: open }}>
          {waiting ? (
            <Hand size={14} color={amber} accessibilityLabel={pending ? "承認待ち" : "答え待ち"} />
          ) : refused ? (
            <Ban size={14} color={amber} accessibilityLabel="実行していません" />
          ) : status === "running" ? (
            <ActivityIndicator size="small" accessibilityLabel="実行中" />
          ) : status === "done" ? (
            <Check size={14} color={t.success} accessibilityLabel="成功" />
          ) : status === "error" ? (
            <X size={14} color={t.danger} accessibilityLabel="失敗" />
          ) : (
            <CircleSlash size={14} color={t.placeholder} accessibilityLabel="結果なし" />
          )}
          <Text style={[s.label, { color: t.label }]}>{label}</Text>
          <Text numberOfLines={1} style={[s.summary, { color: status === "error" && !refused ? t.danger : t.muted }]}>
            {summary ?? ""}
          </Text>
          {waiting || approval ? (
            <Text style={{ fontSize: 12, color: waiting || refused ? amber : t.placeholder }}>{pending ? "承認待ち" : question ? "答え待ち" : MARKS[approval!.status]}</Text>
          ) : null}
          <ChevronRight size={14} color={t.muted} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        </Pressable>
        {open && (
          <View style={[s.body, { borderColor: t.cardBorder }]}>
            {command ? (
              <View style={{ gap: 4 }}>
                <Hint small>コマンド（場所：{command.cwd ?? "作業フォルダ"}）</Hint>
                <Pre>{command.command}</Pre>
                {Object.keys(command.rest).length > 0 ? <Text style={[s.mono, { color: t.muted }]}>{showArgs(command.rest)}</Text> : null}
              </View>
            ) : hasArgs ? (
              <View style={{ gap: 4 }}>
                <Hint small>引数</Hint>
                <Pre>{showArgs(args)}</Pre>
              </View>
            ) : null}
            {!pending && approval?.note ? (
              <Hint small>
                {approval.status.startsWith("auto-") ? "AI の判断" : "理由"}：{approval.note}
              </Hint>
            ) : null}
            {!pending && !question && (
              <View style={{ gap: 4 }}>
                <Hint small>{status === "running" ? "途中経過" : full !== undefined ? "結果の全文" : "結果"}</Hint>
                {text || full ? (
                  <Pre color={status === "error" ? t.danger : undefined}>{full ?? text}</Pre>
                ) : !images.length ? (
                  <Hint>{status === "running" ? "まだありません" : status === "missing" ? "結果がありません" : "（空）"}</Hint>
                ) : null}
                {images.map((img, i) => (
                  <Image key={i} source={{ uri: `data:${img.mimeType};base64,${img.data}` }} style={s.image} resizeMode="contain" />
                ))}
              </View>
            )}
            {call.fullOutputId ? (
              <View style={s.fullRow}>
                {full === undefined ? (
                  <Button size="sm" loading={loading} onPress={() => void loadFull()}>
                    全文を表示
                  </Button>
                ) : (
                  <Button size="sm" onPress={() => setFull(undefined)}>
                    モデルに渡した部分だけを表示
                  </Button>
                )}
                <Hint small style={{ flexShrink: 1 }}>
                  長いため、モデルには一部だけを渡しました
                </Hint>
              </View>
            ) : null}
          </View>
        )}
      </View>
      {pending && <ApprovalCard approval={pending} />}
      {question && <QuestionCard question={question} />}
      {call.appId ? <AppFrame id={call.appId} /> : null}
      {call.ui ? (
        <View style={[s.ui, { borderColor: t.cardBorder }]}>
          <PartsBlocks page={call.ui} />
        </View>
      ) : null}
      {call.files?.length ? <ToolFiles files={call.files} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  label: { fontSize: 13, fontWeight: "500", flexShrink: 0 },
  summary: { fontSize: 13, flex: 1, minWidth: 0 },
  body: { borderTopWidth: StyleSheet.hairlineWidth, padding: 12, gap: 8 },
  pre: { maxHeight: 320, borderRadius: 8, padding: 10 },
  mono: { fontFamily: mono, fontSize: 12, lineHeight: 17 },
  image: { width: "100%", aspectRatio: 1, maxHeight: 320, borderRadius: 8 },
  fullRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  ui: { borderWidth: 1, borderRadius: 12, padding: 14 },
});
