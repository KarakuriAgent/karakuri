// 入力欄の上の、モデルと思考の深さの切り替え（docs/model-override.md）
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { buildModelOverride, resolveEffectiveModel, thinkingLabel, thinkingOptions, type AgentProfile, type ModelOverride, type ThinkingLevel } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { Button, Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";

export function ModelPicker({ agent, override, onChange, note }: { agent: AgentProfile | undefined; override: ModelOverride | undefined; onChange(o: ModelOverride | undefined): void; note: string }) {
  const t = useTheme();
  const { models } = useApp();
  const [open, setOpen] = useState(false);
  const eff = resolveEffectiveModel(agent, models, override);
  const [modelId, setModelId] = useState(eff.model?.id ?? "");
  const [level, setLevel] = useState<ThinkingLevel>(eff.thinkingLevel);
  if (!agent) return null;
  const chosen = models.find((m) => m.id === modelId);

  return (
    <>
      <Pressable
        onPress={() => {
          setModelId(eff.model?.id ?? "");
          setLevel(eff.thinkingLevel);
          setOpen(true);
        }}
        style={s.chip}
      >
        <Text numberOfLines={1} style={{ color: eff.isOverridden ? t.link : t.muted, fontSize: 12.5 }}>
          {eff.model?.name ?? eff.model?.id ?? "モデルなし"}・思考 {thinkingLabel(eff.model, eff.thinkingLevel)}
          {eff.isOverridden ? "（変更中）" : ""} ▾
        </Text>
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable style={s.backdrop} onPress={() => setOpen(false)} />
        <View style={[s.sheet, { backgroundColor: t.bg }]}>
          <Text style={{ color: t.text, fontSize: 17, fontWeight: "600" }}>モデルと思考の深さ</Text>
          <Muted>{note}</Muted>
          <ScrollView style={{ maxHeight: 280 }}>
            {models.map((m) => (
              <Pressable key={m.id} onPress={() => setModelId(m.id)} style={s.option}>
                <Text style={{ color: t.text }}>{modelId === m.id ? "◉" : "○"}</Text>
                <Text style={{ color: t.text, flex: 1 }}>
                  {m.name ?? m.id}
                  {m.id === agent.modelId ? "（既定）" : ""}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={s.levels}>
            {thinkingOptions(chosen).map((o) => (
              <Pressable key={o.value} onPress={() => setLevel(o.value)} style={[s.level, { borderColor: level === o.value ? t.primary : t.border }]}>
                <Text style={{ color: t.text, fontSize: 13 }}>{o.label}</Text>
              </Pressable>
            ))}
          </View>
          <View style={s.row}>
            <Button
              title="既定に戻す"
              onPress={() => {
                onChange(undefined);
                setOpen(false);
              }}
            />
            <Button
              variant="primary"
              title="使う"
              disabled={!chosen}
              onPress={() => {
                onChange(buildModelOverride(agent, models, { modelId, thinkingLevel: level }));
                setOpen(false);
              }}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  chip: { alignSelf: "flex-start", paddingHorizontal: 4 },
  backdrop: { flex: 1, backgroundColor: "#0006" },
  sheet: { padding: 16, gap: 12, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  option: { flexDirection: "row", gap: 8, paddingVertical: 8 },
  levels: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  level: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 },
  row: { flexDirection: "row", gap: 8, justifyContent: "flex-end" },
});
