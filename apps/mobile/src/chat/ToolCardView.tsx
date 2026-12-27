// 道具の呼び出しと結果を 1 枚のカードに。承認と質問もカードの中で答える（Web の ToolCard）
import { Ban, Check, ChevronRight, CircleSlash, FolderOpen, Hand, X } from "lucide-react-native";
import { AppFrame } from "../plugins/AppFrame";
import { PartsBlocks } from "../plugins/PartsView";
import { useContext, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { argsSummary, askedView, commandOf, showArgs, skillOf, textOfParts, workspaceFileOf, type ToolCallView } from "@karakuri/client";
import { WorkspaceContext } from "../bots/FilesPanel";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, mono } from "../ui/kit";
import { ApprovalSummary, Decision } from "./ApprovalCard";
import { Spinner, useLook } from "./look";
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

/** max-h-80 rounded-lg bg-zinc-50 p-3 font-mono text-xs */
function Pre({ children }: { children: string }) {
  const l = useLook();
  return (
    <ScrollView style={[s.pre, { backgroundColor: l.pre }]} contentContainerStyle={{ padding: 12 }} nestedScrollEnabled>
      <Text selectable style={[s.mono, { color: l.text }]}>
        {children}
      </Text>
    </ScrollView>
  );
}

const Label = ({ children }: { children: string }) => {
  const l = useLook();
  return <Text style={[s.xs, { color: l.muted, marginBottom: 4 }]}>{children}</Text>;
};

/** 道具の呼び出し 1 回分。実行中・成功・失敗・結果なしを示し、開くと引数と結果を読める */
export function ToolCardView({ call, title }: { call: ToolCallView; title?: string }) {
  const l = useLook();
  const { api } = useClient();
  const { toolProviders, report } = useApp();
  const [toggled, setOpen] = useState<boolean>();
  const [full, setFull] = useState<string>();
  const [loading, setLoading] = useState(false);
  const { status, pending, approval, question } = call;
  const asked = (call.asked ?? []).map(askedView);
  const waiting = !!pending || !!question;
  const open = toggled ?? waiting; // 返事を待つものは最初から開く
  const label = title ?? (call.name === "read_skill" ? "手順書を読む" : undefined) ?? toolProviders.flatMap((p) => p.tools).find((x) => x.callName === call.name)?.label ?? call.name;
  const text = textOfParts(call.content, "\n");
  const images = (call.content ?? []).flatMap((p) => (p.type === "image" ? [p] : []));
  const args = pending ? pending.args : call.args; // 承認するのは、実際に実行する値
  const hasArgs = !!args && typeof args === "object" && Object.keys(args).length > 0;
  const command = commandOf(call.name, args);
  const workspace = useContext(WorkspaceContext);
  // 書き終わる前や、断ったものは開かない（まだないことがある）
  const file = !waiting && status !== "running" && workspaceFileOf(call.name, args, workspace?.workDir);
  const refused = status === "error" && !!approval && approval.status !== "approved" && approval.status !== "auto-approved";
  const summary = refused ? approval!.note : status === "error" ? text.trim().split("\n")[0] : status === "missing" ? "結果がありません" : (skillOf(call.name, args) ?? argsSummary(args));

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
    <>
      <View style={[s.card, { borderColor: waiting ? l.amberBorder : l.line }]}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Pressable onPress={() => setOpen(!open)} style={s.head} accessibilityState={{ expanded: open }}>
          {waiting ? (
            <Hand size={14} color={l.amberIcon} accessibilityLabel={pending ? "承認待ち" : "答え待ち"} />
          ) : refused ? (
            <Ban size={14} color={l.amberIcon} accessibilityLabel="実行していません" />
          ) : status === "running" ? (
            <Spinner size={14} color={l.sub} />
          ) : status === "done" ? (
            <Check size={14} color={l.green} accessibilityLabel="成功" />
          ) : status === "error" ? (
            <X size={14} color={l.red} accessibilityLabel="失敗" />
          ) : (
            <CircleSlash size={14} color={l.faint} accessibilityLabel="結果なし" />
          )}
          <Text style={[s.label, { color: l.sub }]}>{label}</Text>
          {summary ? (
            <Text numberOfLines={1} style={[s.summary, { color: status === "error" && !refused ? l.red : l.muted }]}>
              {summary}
            </Text>
          ) : null}
          {waiting || approval || asked.length ? (
            <Text style={[s.mark, { color: waiting || refused ? l.amberMark : l.faint }]}>{pending ? "承認待ち" : question ? "答え待ち" : approval ? MARKS[approval.status] : `確認：${asked.at(-1)!.result}`}</Text>
          ) : null}
          <ChevronRight size={14} color={l.sub} style={[!waiting && !approval && !asked.length && { marginLeft: "auto" }, { transform: [{ rotate: open ? "90deg" : "0deg" }] }]} />
        </Pressable>
        {file && workspace ? (
          <Pressable onPress={() => workspace.open(file)} hitSlop={6} style={{ paddingHorizontal: 8, paddingVertical: 6, marginRight: 4 }} accessibilityLabel={`${file} を作業フォルダで開く`}>
            <FolderOpen size={16} color={l.sub} />
          </Pressable>
        ) : null}
        </View>
        {open && (
          <View style={[s.body, { borderColor: l.line }]}>
            {pending?.source ? <Text style={[s.xs, { color: l.muted }]}>「{pending.source.name}」からの依頼です。この会話の Bot が呼んだものではありません</Text> : null}
            {pending && <ApprovalSummary approval={pending} />}
            {command ? (
              <View>
                <Label>{`コマンド（場所：${command.cwd ?? "作業フォルダ"}）`}</Label>
                <Pre>{command.command}</Pre>
                {Object.keys(command.rest).length > 0 ? <Text style={[s.mono, { color: l.muted, marginTop: 4 }]}>{showArgs(command.rest)}</Text> : null}
              </View>
            ) : hasArgs ? (
              <View>
                <Label>引数</Label>
                <Pre>{showArgs(args)}</Pre>
              </View>
            ) : null}
            {!pending && approval?.note ? (
              <Text style={[s.xs, { color: l.muted }]}>
                {approval.status.startsWith("auto-") ? "AI の判断" : "理由"}：{approval.note}
              </Text>
            ) : null}
            {asked.map((q, i) => (
              <View key={i} style={{ gap: 4, borderRadius: 8, padding: 12, backgroundColor: l.pre }}>
                <Text style={[s.xs, { color: l.muted }]}>
                  {q.title}・{q.result}（{q.when}）
                </Text>
                {q.message ? (
                  <Text selectable style={{ fontSize: 13, lineHeight: 20, color: l.text }}>
                    {q.message}
                  </Text>
                ) : null}
                {q.answers.map((a, j) => (
                  <Text key={j} selectable style={{ fontSize: 13, lineHeight: 20, fontWeight: "500", color: l.text }}>
                    {a}
                  </Text>
                ))}
              </View>
            ))}
            {pending ? (
              <Decision key={pending.id} approval={pending} />
            ) : question ? (
              <QuestionCard key={question.id} question={question} />
            ) : (
              <View>
                <Label>{status === "running" ? "途中経過" : full !== undefined ? "結果の全文" : "結果"}</Label>
                {text || full ? (
                  <Pre>{full ?? text}</Pre>
                ) : !images.length ? (
                  <Text style={{ fontSize: 13, color: l.muted }}>{status === "running" ? "まだありません" : status === "missing" ? "結果がありません" : "（空）"}</Text>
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
                <Text style={[s.xs, { color: l.muted, flexShrink: 1 }]}>長いため、モデルには一部だけを渡しました</Text>
              </View>
            ) : null}
          </View>
        )}
      </View>
      {call.appId ? <AppFrame id={call.appId} /> : null}
      {call.ui ? (
        <View style={[s.ui, { borderColor: l.line }]}>
          <PartsBlocks page={call.ui} />
        </View>
      ) : null}
      {call.files?.length ? (
        <View style={{ marginTop: 8 }}>
          <ToolFiles files={call.files} />
        </View>
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  // mt-2 w-fit max-w-full rounded-xl border text-[13px]
  card: { marginTop: 8, alignSelf: "flex-start", maxWidth: "100%", borderWidth: 1, borderRadius: 12 },
  // flex: 1 にしない。カードの幅は中身で決まるので、元の幅が 0 になってカードごとつぶれる
  head: { flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  label: { fontSize: 13, lineHeight: 20, fontWeight: "500", flexShrink: 0 },
  summary: { fontSize: 13, lineHeight: 20, flexShrink: 1, minWidth: 0 },
  mark: { marginLeft: "auto", paddingLeft: 8, fontSize: 12, flexShrink: 0 },
  body: { borderTopWidth: 1, padding: 12, gap: 8 },
  pre: { maxHeight: 320, borderRadius: 8, flexGrow: 0 },
  mono: { fontFamily: mono, fontSize: 12, lineHeight: 16 },
  xs: { fontSize: 12, lineHeight: 16 },
  image: { width: "100%", aspectRatio: 1, maxHeight: 320, borderRadius: 8, marginTop: 8 },
  fullRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  // my-2 rounded-xl border p-3.5
  ui: { marginVertical: 8, borderWidth: 1, borderRadius: 12, padding: 14 },
});
