// Web の settings/ModelsTab.tsx を移したもの
import { useState } from "react";
import { Text, View } from "react-native";
import { Pencil, Plus, Trash2 } from "lucide-react-native";
import { thinkingLabel, thinkingOptions, type ModelConfig } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, Checkbox, confirmAsk, EmptyState, Field, Input, Modal, mono, numOrUndef, Select, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";

export function ModelsTab() {
  const { api } = useClient();
  const { models, providers, agents, reloadConfig, report } = useApp();
  const t = useTheme();
  const [editing, setEditing] = useState<ModelConfig | "new" | null>(null);
  const grouped = providers.map((p) => [p.id, models.filter((m) => m.providerId === p.id)] as const).filter(([, ms]) => ms.length);

  return (
    <View style={{ gap: 16 }}>
      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" icon={Plus} onPress={() => setEditing("new")} disabled={providers.length === 0}>
          モデルを追加
        </Button>
      </View>
      {models.length === 0 && <EmptyState title="モデルがありません">プロバイダーの「モデル取得」から登録するか、手動で追加してください。</EmptyState>}
      {grouped.map(([pid, ms]) => (
        <Card key={pid} padding={0} style={{ gap: 0, overflow: "hidden" }}>
          <Text
            style={{
              borderBottomWidth: 1,
              borderColor: t.cardBorder,
              backgroundColor: t.side,
              paddingHorizontal: 16,
              paddingVertical: 8,
              fontSize: 13,
              lineHeight: 19,
              fontWeight: "500",
              color: t.text,
            }}
          >
            {pid}
          </Text>
          {ms.map((m, i) => {
            const users = agents.filter((a) => a.modelId === m.id);
            return (
              <View
                key={m.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  // divide-zinc-100（ダークは zinc-800）
                  borderTopWidth: i > 0 ? 1 : 0,
                  borderColor: t.hover,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 13, lineHeight: 20, color: t.text }}>
                    {m.modelId}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                    <Badge>ctx {m.contextWindow.toLocaleString()}</Badge>
                    <Badge>out {m.maxTokens.toLocaleString()}</Badge>
                    {m.reasoning && <Badge tone="blue">思考 {thinkingOptions(m).map((o) => thinkingLabel(m, o.value)).join(" / ")}</Badge>}
                    {m.input.includes("image") && <Badge>画像</Badge>}
                    {users.length > 0 && <Badge tone="green">{users.map((u) => u.name).join(", ")} が使用中</Badge>}
                  </View>
                </View>
                <Button size="sm" variant="ghost" icon={Pencil} onPress={() => setEditing(m)} accessibilityLabel="編集" />
                <Button
                  size="sm"
                  variant="danger"
                  icon={Trash2}
                  accessibilityLabel="削除"
                  onPress={async () => {
                    if (!(await confirmAsk(`モデル「${m.id}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
                    try {
                      await api.deleteModel(m.id);
                      await reloadConfig();
                    } catch (e) {
                      report(e);
                    }
                  }}
                />
              </View>
            );
          })}
        </Card>
      ))}
      {editing && <ModelForm initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </View>
  );
}

function ModelForm({ initial, onClose }: { initial?: ModelConfig; onClose(): void }) {
  const { api } = useClient();
  const { providers, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [providerId, setProviderId] = useState(initial?.providerId ?? providers[0]?.id ?? "");
  const [modelId, setModelId] = useState(initial?.modelId ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [ctx, setCtx] = useState(String(initial?.contextWindow ?? 200000));
  const [maxTok, setMaxTok] = useState(String(initial?.maxTokens ?? 8192));
  const [reasoning, setReasoning] = useState(initial?.reasoning ?? false);
  const [image, setImage] = useState(initial?.input.includes("image") ?? false);
  const [cost, setCost] = useState({
    input: String(initial?.cost?.input ?? ""),
    output: String(initial?.cost?.output ?? ""),
    cacheRead: String(initial?.cost?.cacheRead ?? ""),
    cacheWrite: String(initial?.cost?.cacheWrite ?? ""),
  });
  const [compat, setCompat] = useState(initial?.compat ? JSON.stringify(initial.compat, null, 2) : "");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      let c: Record<string, unknown> | undefined;
      if (compat.trim()) {
        try {
          c = JSON.parse(compat);
        } catch {
          throw new Error("compat は JSON で入力してください");
        }
      }
      const hasCost = Object.values(cost).some((v) => v.trim() !== "");
      const body = {
        providerId,
        modelId: modelId.trim(),
        name: name.trim() || undefined,
        contextWindow: Number(ctx),
        maxTokens: Number(maxTok),
        reasoning,
        // 対応を外したら、切り替え方の設定も消す（残すと対応ありに戻る）
        ...(initial?.thinking && !reasoning ? { thinking: null } : {}),
        input: (image ? ["text", "image"] : ["text"]) as ModelConfig["input"],
        compat: c,
        cost: hasCost
          ? { input: numOrUndef(cost.input) ?? 0, output: numOrUndef(cost.output) ?? 0, cacheRead: numOrUndef(cost.cacheRead) ?? 0, cacheWrite: numOrUndef(cost.cacheWrite) ?? 0 }
          : undefined,
      };
      if (initial) await api.updateModel(initial.id, body);
      else await api.createModel({ ...body, thinking: undefined });
      await reloadConfig();
      toast("保存しました", "success");
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? `モデルを編集: ${initial.id}` : "モデルを追加"}
      footer={
        <>
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!providerId || !modelId.trim() || !Number(ctx) || !Number(maxTok)} onPress={() => void submit()}>
            保存
          </Button>
        </>
      }
    >
      {/* Web と同じく、スマホの幅でも 2 列（grid-cols-2 gap-3） */}
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Field label="プロバイダー" style={{ flex: 1 }}>
          <Select title="プロバイダー" value={providerId || undefined} options={providers.map((p) => ({ value: p.id, label: p.id }))} onChange={setProviderId} disabled={!!initial} />
        </Field>
        <Field label="表示名（任意）" style={{ flex: 1 }}>
          <Input value={name} onChangeText={setName} />
        </Field>
      </View>
      <Field label="モデル ID" hint={initial ? undefined : `登録 ID は ${providerId || "provider"}/${modelId || "model"} になります`}>
        <Input value={modelId} onChangeText={setModelId} placeholder="claude-sonnet-5-5" autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono }} />
      </Field>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Field label="コンテキスト長" style={{ flex: 1 }}>
          <Input keyboardType="number-pad" value={ctx} onChangeText={setCtx} />
        </Field>
        <Field label="最大出力トークン" style={{ flex: 1 }}>
          <Input keyboardType="number-pad" value={maxTok} onChangeText={setMaxTok} />
        </Field>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 20, rowGap: 8 }}>
        <Checkbox label="推論（thinking）対応" checked={reasoning} onChange={setReasoning} />
        <Checkbox label="画像入力" checked={image} onChange={setImage} />
      </View>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>料金（USD / 100 万トークン・任意）</Text>
        {/* Web と同じく 4 列（grid-cols-4 gap-2） */}
        <View style={{ flexDirection: "row", gap: 8 }}>
          {(["input", "output", "cacheRead", "cacheWrite"] as const).map((k) => (
            <Input
              key={k}
              keyboardType="decimal-pad"
              value={cost[k]}
              onChangeText={(v) => setCost({ ...cost, [k]: v })}
              placeholder={k}
              style={{ flex: 1, minWidth: 0 }}
            />
          ))}
        </View>
      </View>
      <Field label="compat（JSON・任意）" hint={'pi-ai の互換設定。例: OpenAI 互換サーバーで推論形式を指定 {"thinkingFormat": "qwen"}'}>
        <Textarea rows={3} value={compat} onChangeText={setCompat} autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono, fontSize: 12 }} />
      </Field>
    </Modal>
  );
}
