// 承認待ちの道具。許可か拒否を、実行する内容を見てから選ぶ（通知の上では選ばせない）。Web の ToolCard の Decision と Summary
import { useContext, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MessageCircleQuestion } from "lucide-react-native";
import { ApiError, type ToolApproval } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Input } from "../ui/kit";
import { useVoice } from "../voice/VoiceCall";
import { AskContext } from "./host";
import { Spinner, useLook } from "./look";

const RESULT = { approve: "許可", deny: "拒否" } as const;

/** AI の要約。実行する内容そのものは、必ず別に出す */
export function ApprovalSummary({ approval: { summary, reasons } }: { approval: ToolApproval }) {
  const l = useLook();
  return (
    <View style={[s.summary, { backgroundColor: l.amberBox }]}>
      {reasons?.length ? <Text style={{ fontSize: 13, lineHeight: 20, fontWeight: "500", color: l.amberText }}>{reasons.join("、")}です</Text> : null}
      {!summary ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Spinner size={14} color={l.muted} />
          <Text style={[s.xs, { color: l.muted, flex: 1 }]}>AI が要約しています。待たずに決めても構いません</Text>
        </View>
      ) : "error" in summary ? (
        <Text style={[s.xs, { color: l.muted }]}>要約できませんでした（{summary.error}）</Text>
      ) : (
        <>
          <View style={{ gap: 4 }}>
            {(
              [
                ["やりたいこと", summary.purpose],
                ["起きること", summary.effect],
                ["気をつけること", summary.caution],
              ] as const
            ).map(([k, v]) =>
              v ? (
                <View key={k} style={{ flexDirection: "row", gap: 12 }}>
                  <Text style={[s.sm, { color: l.muted, width: 91 }]}>{k}</Text>
                  <Text selectable style={[s.sm, { color: l.text, flex: 1 }]}>
                    {v}
                  </Text>
                </View>
              ) : null,
            )}
          </View>
          <Text style={[s.xs, { color: l.muted }]}>AI の要約です。間違うことがあるので、下の内容も確かめてください</Text>
        </>
      )}
    </View>
  );
}

/** 許可か拒否を選ぶ */
export function Decision({ approval }: { approval: ToolApproval }) {
  const l = useLook();
  const { api } = useClient();
  const { report, toast, reloadApprovals, reloadConfig } = useApp();
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [note, setNote] = useState<string>();
  /** 「今後」を押した後の、登録する内容の選択 */
  const [always, setAlways] = useState<{ decision: "approve" | "deny"; index: number }>();
  const canAsk = useContext(AskContext);
  // プラグインからの呼び出しは、この会話の AI が決めたものではない
  const ask = approval.source ? undefined : canAsk;
  // 通話中は、声で答える承認と食い違わないよう「今後も」は出さない（Web と同じ）
  const inCall = useVoice().status !== "idle";
  const options = !inCall && approval.remember ? approval.remember : { allow: [], deny: [] };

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

  if (always) {
    const list = options[always.decision === "approve" ? "allow" : "deny"];
    return (
      <View style={{ gap: 8 }}>
        <Text style={[s.xs, { color: l.muted, marginBottom: 2 }]}>{approval.source ? `${approval.source.name} の呼び出し` : "この Bot "}では、次から聞かずに{RESULT[always.decision]}するもの</Text>
        {list.map((o, i) => (
          <Pressable key={i} onPress={() => setAlways({ ...always, index: i })} style={s.radioRow} accessibilityRole="radio" accessibilityState={{ checked: always.index === i }}>
            <View style={[s.radio, { borderColor: always.index === i ? l.solid : l.faint }]}>{always.index === i ? <View style={[s.radioDot, { backgroundColor: l.solid }]} /> : null}</View>
            <Text style={[s.sm, { flex: 1, color: l.text }]}>{o.label}</Text>
          </Pressable>
        ))}
        <View style={[s.row, { paddingTop: 4 }]}>
          <Button size="sm" disabled={!!busy} onPress={() => setAlways(undefined)}>
            戻る
          </Button>
          <Button size="sm" variant="primary" loading={!!busy} onPress={() => void decide(always.decision, always.index)}>
            {always.decision === "approve" ? "登録して、許可して実行" : "登録して拒否"}
          </Button>
        </View>
      </View>
    );
  }

  return (
    <View style={{ gap: 8 }}>
      {note !== undefined && <Input value={note} maxLength={1000} onChangeText={setNote} placeholder={`拒否の理由（${approval.source?.name ?? "Bot"} に伝えます）`} accessibilityLabel="拒否の理由" />}
      <View style={s.row}>
        <Button size="sm" loading={busy === "deny"} disabled={!!busy} onPress={() => void decide("deny")}>
          拒否
        </Button>
        {options.deny.length > 0 && (
          <Button size="sm" disabled={!!busy} onPress={() => setAlways({ decision: "deny", index: 0 })}>
            今後も拒否…
          </Button>
        )}
        <Button size="sm" variant="primary" loading={busy === "approve"} disabled={!!busy} onPress={() => void decide("approve")}>
          許可して実行
        </Button>
        {options.allow.length > 0 && (
          <Button size="sm" disabled={!!busy} onPress={() => setAlways({ decision: "approve", index: 0 })}>
            今後も許可…
          </Button>
        )}
        {ask && (
          <Button size="sm" icon={MessageCircleQuestion} disabled={!!busy} onPress={() => ask(approval)}>
            AI に質問
          </Button>
        )}
      </View>
      <View style={[s.row, { columnGap: 16, rowGap: 4 }]}>
        {note === undefined && (
          <Text style={[s.xs, { color: l.muted }]} onPress={() => setNote("")}>
            理由を添えて拒否
          </Text>
        )}
        {!inCall && approval.remember && !options.allow.length ? <Text style={[s.xs, { color: l.muted }]}>条件で承認が必要になっているため、今後の許可は設定から変えてください</Text> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  summary: { borderRadius: 8, padding: 12, gap: 6 },
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 13, lineHeight: 20 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  radioRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  radio: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, alignItems: "center", justifyContent: "center", marginTop: 2 },
  radioDot: { width: 8, height: 8, borderRadius: 4 },
});
