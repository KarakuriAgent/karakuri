// Web の settings/JudgeCard.tsx を移したもの
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { AgentProfile } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Card, Field, H2, Hint, Select, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";

function ErrorNote({ children }: { children: string }) {
  const t = useTheme();
  return <Text style={{ borderRadius: 8, overflow: "hidden", backgroundColor: t.tones.red.bg, color: t.tones.red.fg, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, lineHeight: 20 }}>{children}</Text>;
}

/** 「自動」にした道具を判定する AI */
export function JudgeCard() {
  const { api } = useClient();
  const { settings, models, reloadConfig, toast, report } = useApp();
  const saved = settings.approvalJudge;
  const [modelId, setModelId] = useState(saved?.modelId ?? "");
  const [guide, setGuide] = useState(saved?.guide ?? "");
  const [busy, setBusy] = useState(false);
  const lost = !!modelId && !models.some((m) => m.id === modelId);
  const dirty = modelId !== (saved?.modelId ?? "") || guide.trim() !== (saved?.guide ?? "");

  const save = async () => {
    setBusy(true);
    try {
      await api.updateSettings({ approvalJudge: modelId || guide.trim() ? { ...(modelId ? { modelId } : {}), ...(guide.trim() ? { guide: guide.trim() } : {}) } : null });
      await reloadConfig();
      toast("保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding={16}>
      <View style={{ gap: 4 }}>
        <H2>自動判定</H2>
        <Hint>「自動」にした道具は、会話とは別の AI が、使う直前に許可か拒否を決めます。迷ったときや失敗したときは拒否します。ここはすべての Bot に共通の設定で、Bot ごとの設定は Bot の編集画面で足せます。</Hint>
      </View>
      <Field label="判定に使うモデル" hint={modelId ? "道具の引数と、ユーザーの直近の発言が、このモデルの提供元に送られます" : "送り先は増えませんが、小さいモデルでは判断を間違えやすくなります"}>
        <Select
          title="判定に使うモデル"
          value={modelId}
          onChange={setModelId}
          options={[{ value: "", label: "Bot と同じモデル" }, ...(lost ? [{ value: modelId, label: `${modelId}（削除済み）` }] : []), ...models.map((m) => ({ value: m.id, label: m.id }))]}
        />
      </Field>
      {lost && <ErrorNote>このモデルは削除されています。選び直すまで、「自動」の道具はすべて拒否されます。</ErrorNote>}
      <Field label="判断の目安（任意）">
        <Textarea rows={3} maxLength={4000} value={guide} onChangeText={setGuide} placeholder="自分だけの予定の追加は許可。ほかの人を招待するものは拒否" />
      </Field>
      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" size="sm" loading={busy} disabled={!dirty} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </Card>
  );
}

type Judge = NonNullable<AgentProfile["approvalJudge"]>;
const COMMON = "";
/** モデルの ID に使えない文字を入れて、重ならないようにする */
const SAME = "(same)";

/** 自動判定のうち、このエージェントだけの設定。共通の設定に重ねる */
export function AgentJudge({ value, onChange, agentModelId }: { value: Judge; onChange(v: Judge): void; agentModelId: string }) {
  const { settings, models } = useApp();
  const t = useTheme();
  const common = settings.approvalJudge;
  const selected = value.modelId === undefined ? COMMON : (value.modelId ?? SAME);
  const effective = (value.modelId === undefined ? common?.modelId : value.modelId) ?? agentModelId;
  const lost = !models.some((m) => m.id === effective);
  const setModel = (v: string) => {
    const { modelId: _old, ...rest } = value;
    onChange(v === COMMON ? rest : { ...rest, modelId: v === SAME ? null : v });
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>自動判定</Text>
        <Hint small>「自動」にした道具を使う直前の判定です。設定の「道具」にある共通の設定に、ここでの設定を重ねます。</Hint>
      </View>
      <Field label="判定に使うモデル" hint={effective !== agentModelId ? "道具の引数と、ユーザーの直近の発言が、このモデルの提供元に送られます" : undefined}>
        <Select
          title="判定に使うモデル"
          value={selected}
          onChange={setModel}
          options={[
            { value: COMMON, label: `共通に合わせる（${common?.modelId ?? "Bot と同じモデル"}）` },
            { value: SAME, label: "この Bot と同じモデル" },
            ...(value.modelId && lost ? [{ value: value.modelId, label: `${value.modelId}（削除済み）` }] : []),
            ...models.map((m) => ({ value: m.id, label: m.id })),
          ]}
        />
      </Field>
      {lost && effective && <ErrorNote>判定に使うモデルは削除されています。選び直すまで、「自動」の道具はすべて拒否されます。</ErrorNote>}
      <Field label="この Bot だけの判断の目安（任意）" hint="共通の目安と両方を使います。食い違うときは、こちらを優先します">
        <Textarea rows={3} maxLength={4000} value={value.guide ?? ""} onChangeText={(v) => onChange({ ...value, guide: v })} placeholder="ページの読み取りは自由。メールの送信は拒否" />
      </Field>
      {common?.guide ? (
        <View style={{ borderRadius: 8, backgroundColor: t.side, paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color: t.subtle }}>共通の目安</Text>
          <ScrollView style={{ marginTop: 4, maxHeight: 128 }} nestedScrollEnabled>
            <Text selectable style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>
              {common.guide}
            </Text>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}
