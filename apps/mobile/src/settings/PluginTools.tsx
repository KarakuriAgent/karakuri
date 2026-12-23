// Web の settings/PluginTools.tsx を移したもの
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ChevronRight } from "lucide-react-native";
import { ACTION_LABEL, pluginToolGroups, type PluginInfoView, type ToolPolicy } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Field, Hint, Select, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { PolicyEditor } from "./PolicyEditor";

/** プラグインが呼ぶ道具の権限と、自動判定。Bot の設定とは別に決める */
export function PluginTools({ p }: { p: PluginInfoView }) {
  const { toolProviders } = useApp();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  if (!p.capabilities.includes("tools:call")) return null;
  const count = pluginToolGroups(toolProviders).reduce((n, g) => n + g.tools.length, 0);
  return (
    <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderColor: t.surface }}>
      <Pressable hitSlop={6} onPress={() => setOpen(!open)} accessibilityState={{ expanded: open }} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <ChevronRight size={14} color={t.label} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        <Text style={{ fontSize: 12, fontWeight: "500", color: t.label }}>道具の権限（{count} 個）</Text>
      </Pressable>
      {open && <PluginToolsForm p={p} />}
    </View>
  );
}

function PluginToolsForm({ p }: { p: PluginInfoView }) {
  const { api } = useClient();
  const { toolProviders, settings, models, reloadConfig, toast, report } = useApp();
  const th = useTheme();
  // 触ったものだけを持ち、保存のときに今の設定へ重ねる（開いている間に「今後も許可」で足されたものを消さない）
  const [changed, setChanged] = useState<Record<string, ToolPolicy | undefined>>({});
  const [judge, setJudge] = useState(p.toolJudge ?? {});
  const [busy, setBusy] = useState(false);
  const policyOf = (name: string) => (name in changed ? changed[name] : p.toolPolicies?.[name]);
  const common = settings.approvalJudge;
  const modelId = judge.modelId ?? common?.modelId;
  const lost = !!modelId && !models.some((m) => m.id === modelId);
  const guide = judge.guide?.trim();
  const dirty = Object.keys(changed).length > 0 || judge.modelId !== p.toolJudge?.modelId || (guide ?? "") !== (p.toolJudge?.guide ?? "");

  const save = async () => {
    setBusy(true);
    try {
      const next = Object.fromEntries(Object.entries({ ...p.toolPolicies, ...changed }).filter((e): e is [string, ToolPolicy] => !!e[1]));
      await api.updatePluginConfig(p.id, { toolPolicies: next, toolJudge: { ...(judge.modelId ? { modelId: judge.modelId } : {}), ...(guide ? { guide } : {}) } });
      await reloadConfig();
      setChanged({});
      toast("保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ marginTop: 8, gap: 16 }}>
      <Hint small>このプラグインが道具を呼んだときの扱いです。決めていない道具は、毎回承認が要ります。設定の「道具」で禁止したものは、ここで許可しても使えません。</Hint>
      {pluginToolGroups(toolProviders).map(({ provider, tools }) => (
        <View key={provider.id} style={{ gap: 10 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: th.text }}>{provider.name}</Text>
          {tools.map((t) => (
            <View key={t.callName} style={{ gap: 4 }}>
              <Text style={{ fontSize: 14, lineHeight: 20, color: th.text }}>{t.label ?? t.name}</Text>
              <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 16, color: th.subtle }}>
                {t.description}
              </Text>
              <PolicyEditor
                tool={t}
                value={policyOf(t.callName)}
                inherit={`決めない（${ACTION_LABEL.ask}）`}
                locked={provider.policies?.[t.name]?.action === "deny" && !provider.policies[t.name]!.rules.length ? "設定の「道具」で禁止しています" : undefined}
                onChange={(v) => setChanged({ ...changed, [t.callName]: v })}
              />
            </View>
          ))}
        </View>
      ))}
      <Field label="自動判定に使うモデル" hint={modelId ? "道具の引数と、話している会話のユーザーの直近の発言が、このモデルの提供元に送られます" : "決めるまで、「自動」の道具は毎回承認が要ります"}>
        <Select
          title="自動判定に使うモデル"
          value={judge.modelId ?? ""}
          onChange={(v) => setJudge({ ...judge, modelId: v || undefined })}
          options={[
            { value: "", label: `共通に合わせる（${common?.modelId ?? "決まっていません"}）` },
            ...(judge.modelId && lost ? [{ value: judge.modelId, label: `${judge.modelId}（削除済み）` }] : []),
            ...models.map((m) => ({ value: m.id, label: m.id })),
          ]}
        />
      </Field>
      {lost && <Text style={{ fontSize: 12, lineHeight: 16, color: th.tones.red.fg }}>判定に使うモデルは削除されています。選び直すまで、「自動」の道具は毎回承認が要ります。</Text>}
      <Field label="判断の目安（任意）" hint="設定の「道具」にある共通の目安に足します">
        <Textarea rows={3} maxLength={4000} value={judge.guide ?? ""} onChangeText={(v) => setJudge({ ...judge, guide: v })} placeholder="読み取りは自由。送信や削除は承認に回す" />
      </Field>
      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" size="sm" loading={busy} disabled={!dirty} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </View>
  );
}
