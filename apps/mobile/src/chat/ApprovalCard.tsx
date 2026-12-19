// 承認待ちの道具。許可か拒否を、実行する内容を見てから選ぶ（通知の上では選ばせない）
import { useContext, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ApiError, commandOf, showArgs, type ToolApproval } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Field, Muted } from "../ui/parts";
import { mono } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useVoice } from "../voice/VoiceCall";
import { AskContext } from "./host";

const RESULT = { approve: "許可", deny: "拒否" } as const;

function Summary({ approval: { summary, reasons } }: { approval: ToolApproval }) {
  const t = useTheme();
  return (
    <View style={[s.summary, { backgroundColor: t.warnBg }]}>
      {reasons?.length ? <Text style={{ color: t.warn, fontWeight: "600" }}>{reasons.join("、")}です</Text> : null}
      {!summary ? (
        <Muted>AI が要約しています。待たずに決めても構いません</Muted>
      ) : "error" in summary ? (
        <Muted>要約できませんでした（{summary.error}）</Muted>
      ) : (
        <>
          {(
            [
              ["やりたいこと", summary.purpose],
              ["起きること", summary.effect],
              ["気をつけること", summary.caution],
            ] as const
          ).map(([k, v]) =>
            v ? (
              <Text key={k} style={{ color: t.text, lineHeight: 20 }}>
                <Text style={{ color: t.muted }}>{k}　</Text>
                {v}
              </Text>
            ) : null,
          )}
          <Muted>AI の要約です。間違うことがあるので、下の内容も確かめてください</Muted>
        </>
      )}
    </View>
  );
}

export function ApprovalCard({ approval, botName }: { approval: ToolApproval; botName?: string }) {
  const t = useTheme();
  const { api } = useClient();
  const { report, toast, reloadApprovals, reloadConfig } = useApp();
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [note, setNote] = useState<string>();
  const [always, setAlways] = useState<{ decision: "approve" | "deny"; index: number }>();
  const ask = useContext(AskContext);
  // 通話中は、声で答える承認と食い違わないよう「今後も」は出さない（Web と同じ）
  const inCall = useVoice().status !== "idle";
  const options = !inCall && approval.remember ? approval.remember : { allow: [], deny: [] };
  const command = commandOf(approval.tool, approval.args);

  const decide = async (decision: "approve" | "deny", remember?: number) => {
    setBusy(decision);
    try {
      const reason = decision === "deny" ? note?.trim() : "";
      const r = await api.decideApproval(approval.id, decision, { ...(reason ? { note: reason } : {}), ...(remember === undefined ? {} : { remember }) });
      if (r.remembered) toast(`今後も${RESULT[decision]}します：${r.remembered}`, "success");
      if (r.rememberError) toast(`今回だけ${RESULT[decision]}しました。登録できませんでした：${r.rememberError}`, "error");
      if (remember !== undefined) await reloadConfig().catch(report);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) toast(e.message);
      else report(e);
      setBusy(null);
    }
    await reloadApprovals().catch(report);
  };

  return (
    <View style={[s.card, { borderColor: t.warn }]}>
      <Text style={{ color: t.text, fontWeight: "600" }}>
        {botName ? `${botName}：` : ""}承認を待っています：{approval.tool}
      </Text>
      <Summary approval={approval} />
      {command ? (
        <View style={{ gap: 4 }}>
          <Muted style={{ fontSize: 12 }}>コマンド（場所：{command.cwd ?? "作業フォルダ"}）</Muted>
          <ScrollView style={[s.args, { backgroundColor: t.code }]} nestedScrollEnabled>
            <Text selectable style={[s.mono, { color: t.text }]}>
              {command.command}
            </Text>
          </ScrollView>
          {Object.keys(command.rest).length > 0 ? <Text style={[s.mono, { color: t.muted }]}>{showArgs(command.rest)}</Text> : null}
        </View>
      ) : (
        <ScrollView horizontal style={[s.args, { backgroundColor: t.code }]}>
          <Text selectable style={[s.mono, { color: t.text }]}>
            {showArgs(approval.args)}
          </Text>
        </ScrollView>
      )}
      {always ? (
        <View style={{ gap: 8 }}>
          <Muted>この Bot では、次から聞かずに{RESULT[always.decision]}するもの</Muted>
          {options[always.decision === "approve" ? "allow" : "deny"].map((o, i) => (
            <Pressable key={i} onPress={() => setAlways({ ...always, index: i })} style={s.radio}>
              <Text style={{ color: t.text }}>{always.index === i ? "◉" : "○"}</Text>
              <Text style={{ color: t.text, flex: 1 }}>{o.label}</Text>
            </Pressable>
          ))}
          <View style={s.row}>
            <Button small title="戻る" disabled={!!busy} onPress={() => setAlways(undefined)} />
            <Button small variant="primary" loading={!!busy} title={always.decision === "approve" ? "登録して、許可して実行" : "登録して拒否"} onPress={() => void decide(always.decision, always.index)} />
          </View>
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          {note !== undefined && <Field value={note} onChangeText={setNote} maxLength={1000} placeholder="拒否の理由（Bot に伝えます）" />}
          <View style={s.row}>
            <Button small title="拒否" loading={busy === "deny"} disabled={!!busy} onPress={() => void decide("deny")} />
            <Button small variant="primary" title="許可して実行" loading={busy === "approve"} disabled={!!busy} onPress={() => void decide("approve")} />
          </View>
          <View style={s.row}>
            {ask && <Button small variant="ghost" title="AI に質問" disabled={!!busy} onPress={() => ask(approval)} />}
            {note === undefined && <Button small variant="ghost" title="理由を添えて拒否" onPress={() => setNote("")} />}
            {options.allow.length > 0 && <Button small variant="ghost" title="今後も許可…" disabled={!!busy} onPress={() => setAlways({ decision: "approve", index: 0 })} />}
            {options.deny.length > 0 && <Button small variant="ghost" title="今後も拒否…" disabled={!!busy} onPress={() => setAlways({ decision: "deny", index: 0 })} />}
          </View>
          {!inCall && approval.remember && !options.allow.length ? <Muted style={{ fontSize: 12 }}>条件で承認が必要になっているため、今後の許可は設定から変えてください</Muted> : null}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 10 },
  summary: { borderRadius: 8, padding: 10, gap: 6 },
  args: { borderRadius: 8, padding: 10, maxHeight: 220 },
  mono: { fontFamily: mono, fontSize: 12.5, lineHeight: 18 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  radio: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
});
