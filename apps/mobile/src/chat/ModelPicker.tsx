// 入力欄の上の、モデルと思考の深さの切り替え（docs/model-override.md）。Web の ModelOverridePicker を移したもの
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";
import { AlertTriangle, Check, ChevronDown, RotateCcw } from "lucide-react-native";
import { buildModelOverride, closestLevel, resolveEffectiveModel, thinkingLabel, thinkingOptions, type AgentProfile, type ModelOverride, type ThinkingLevel } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { Button, Field, Hint, Modal } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useLook } from "./look";

export function ModelPicker({
  agent,
  override,
  scope,
  disabled,
  onChange,
}: {
  agent: AgentProfile | undefined;
  override: ModelOverride | undefined;
  /** session: 通常チャット（セッションに保存） / temporary: Bot チャット（画面滞在時のみ） */
  scope: "session" | "temporary";
  disabled?: boolean;
  onChange(next: ModelOverride | undefined): void;
}) {
  const t = useTheme();
  const l = useLook();
  const dark = useColorScheme() === "dark";
  const { models, providers } = useApp();
  const [open, setOpen] = useState(false);
  const effective = useMemo(() => resolveEffectiveModel(agent, models, override), [agent, models, override]);
  // プロバイダーごとに分ける。どれにも属さないものは「その他」
  const grouped = useMemo(() => {
    const known = new Set<string>();
    const list = providers
      .map((p) => {
        const ms = models.filter((m) => m.providerId === p.id);
        ms.forEach((m) => known.add(m.id));
        return [p.id, ms] as const;
      })
      .filter(([, ms]) => ms.length > 0);
    const rest = models.filter((m) => !known.has(m.id));
    return rest.length ? [...list, ["その他", rest] as const] : list;
  }, [models, providers]);

  // 無効化されたら閉じる
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  if (!agent) return null;

  const activeModelId = effective.model?.id ?? agent.modelId;
  const activeModelLabel = effective.model?.name ?? effective.model?.modelId ?? agent.modelId;
  const canReset = effective.isOverridden || !!effective.missingModelId;
  const reasoning = !!effective.model?.reasoning;

  const pickModel = (modelId: string) => {
    const nextModel = models.find((m) => m.id === modelId);
    onChange(buildModelOverride(agent, models, { modelId, thinkingLevel: closestLevel(nextModel, effective.thinkingLevel) }));
  };
  const pickThinking = (thinkingLevel: ThinkingLevel) => onChange(buildModelOverride(agent, models, { modelId: activeModelId, thinkingLevel }));

  const scopeNote = scope === "session" ? "このチャットに保存されます。新しいチャットでは既定のモデルが使われます。" : "この画面を開いている間だけ有効です。別の画面に移ると既定に戻ります。";
  // Web の bg-amber-50 text-amber-800 / bg-blue-50 text-blue-700 / text-zinc-500
  const chip = effective.missingModelId
    ? { bg: l.amberBanner, fg: l.amberText }
    : effective.isOverridden
      ? dark
        ? { bg: "rgba(23,37,84,0.6)", fg: "#93c5fd" }
        : { bg: "#eff6ff", fg: "#1d4ed8" }
      : { bg: "transparent", fg: dark ? "#a1a1aa" : "#71717a" };

  return (
    <>
      <Pressable
        disabled={disabled || models.length === 0}
        onPress={() => setOpen(true)}
        accessibilityLabel={effective.isOverridden ? (scope === "session" ? "このチャットのモデル設定を変更中" : "この画面のみモデル設定を一時変更中") : "モデル設定を変更"}
        style={[s.chip, { backgroundColor: chip.bg, opacity: disabled || models.length === 0 ? 0.5 : 1 }]}
      >
        {effective.isOverridden ? <View style={[s.dot, { backgroundColor: "#3b82f6" }]} /> : null}
        {effective.missingModelId ? <AlertTriangle size={12} color={chip.fg} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, fontWeight: "500", color: chip.fg }}>
          {activeModelLabel}
        </Text>
        {reasoning ? <Text style={{ fontSize: 12, color: chip.fg, opacity: 0.8 }}>· 思考 {thinkingLabel(effective.model, effective.thinkingLevel)}</Text> : null}
        <ChevronDown size={14} color={chip.fg} style={{ opacity: 0.7 }} />
      </Pressable>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="モデル設定"
        footer={
          <>
            {canReset ? (
              <Button style={{ marginRight: "auto" }} variant="ghost" size="sm" icon={RotateCcw} onPress={() => onChange(undefined)}>
                既定に戻す
              </Button>
            ) : null}
            <Button size="sm" variant="primary" onPress={() => setOpen(false)}>
              完了
            </Button>
          </>
        }
      >
        <Hint small>{scopeNote}</Hint>
        {effective.missingModelId ? (
          <View style={[s.warn, { backgroundColor: t.tones.amber.bg }]}>
            <View style={{ marginTop: 2 }}>
              <AlertTriangle size={14} color={t.tones.amber.fg} />
            </View>
            <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: t.tones.amber.fg }}>以前選んでいたモデル（{effective.missingModelId}）は削除されたため、既定のモデルを使います。</Text>
          </View>
        ) : null}
        <Field label="モデル">
          <View style={[s.list, { borderColor: t.border }]}>
            {grouped.map(([pid, ms]) => (
              <View key={pid}>
                <Text style={[s.group, { color: t.muted }]}>{pid}</Text>
                {ms.map((m) => (
                  <Pressable key={m.id} onPress={() => pickModel(m.id)} style={({ pressed }) => [s.option, pressed && { backgroundColor: t.hover }]}>
                    <Text style={{ flex: 1, fontSize: 14, color: t.text }}>{m.name && m.name !== m.modelId ? `${m.name} (${m.modelId})` : m.modelId}</Text>
                    {m.id === activeModelId ? <Check size={16} color={t.text} /> : null}
                  </Pressable>
                ))}
              </View>
            ))}
          </View>
        </Field>
        <Field label="思考の深さ" hint={reasoning ? undefined : "このモデルには思考の設定がありません"}>
          <View style={s.levels}>
            {thinkingOptions(effective.model).map((o) => {
              const on = effective.thinkingLevel === o.value;
              return (
                <Pressable
                  key={o.value}
                  disabled={!reasoning}
                  onPress={() => pickThinking(o.value)}
                  style={[s.level, { borderColor: on ? t.primary : t.border, backgroundColor: on ? t.primary : "transparent", opacity: reasoning ? 1 : 0.5 }]}
                >
                  <Text style={{ fontSize: 13, color: on ? t.onPrimary : t.text }}>{o.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </Field>
        {scope === "temporary" && effective.narrowerContext ? <Hint small>既定よりコンテキストが短いモデルです。会話の末尾だけを渡して実行します（元の履歴は縮めません）。</Hint> : null}
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  // inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs
  chip: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%", minHeight: 32, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  warn: { flexDirection: "row", gap: 8, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  list: { borderWidth: 1, borderRadius: 8, paddingVertical: 4 },
  group: { fontSize: 11, fontWeight: "600", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 2 },
  option: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, paddingHorizontal: 12 },
  levels: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  level: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
});
