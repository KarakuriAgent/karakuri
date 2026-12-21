// Web の settings/ToolPicker.tsx を移したもの
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ChevronRight } from "lucide-react-native";
import type { ToolBinding, ToolPolicy, ToolProviderView } from "@karakuri/client";
import { describeAction } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { CommandSettingsEditor } from "./CommandSettings";
import { PolicyEditor } from "./PolicyEditor";
import { Checkbox, Hint } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useOpenSettings } from "./nav";

/** Bot が使う道具を 1 つずつ選ぶ */
export function ToolPicker({
  value,
  onChange,
  agentId,
  secrets,
  onSecrets,
}: {
  value: ToolBinding[];
  onChange(v: ToolBinding[]): void;
  /** まだ作っていなければ undefined */
  agentId?: string;
  /** 入力した秘密の値。保存するまで送らない */
  secrets: Record<string, string>;
  onSecrets(v: Record<string, string>): void;
}) {
  const openSettings = useOpenSettings();
  const { toolProviders } = useApp();
  const th = useTheme();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const chosen = (id: string) => value.find((b) => b.providerId === id)?.include ?? [];
  const policiesOf = (id: string) => value.find((b) => b.providerId === id)?.policies ?? {};
  const set = (id: string, include: string[]) => {
    const rest = value.filter((b) => b.providerId !== id);
    const kept = Object.entries(policiesOf(id)).filter(([n]) => include.includes(n));
    onChange(include.length ? [...rest, { ...value.find((b) => b.providerId === id), providerId: id, include, policies: Object.fromEntries(kept) }] : rest);
  };
  const setPolicy = (id: string, name: string, p?: ToolPolicy) => {
    const { [name]: _old, ...others } = policiesOf(id);
    onChange(value.map((b) => (b.providerId === id ? { ...b, policies: p ? { ...others, [name]: p } : others } : b)));
  };
  const shown = (p: ToolProviderView) => p.tools.filter((t) => !p.expose || p.expose.includes(t.name));
  const usable = toolProviders.filter((p) => p.enabled).flatMap((p) => shown(p).filter((t) => chosen(p.id).includes(t.name)));
  const amber = { fontSize: 12, lineHeight: 16, color: th.tones.amber.fg } as const;
  // 説明などは、チェックの四角（16）と間（8）の分だけ下げる（Web の pl-6）
  const indent = { paddingLeft: 24 } as const;

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: th.label }}>道具</Text>
        {usable.length > 0 && (
          <Hint small style={{ flexShrink: 1, textAlign: "right" }}>
            {usable.length} 個 · 説明に約 {usable.reduce((n, t) => n + t.tokens, 0).toLocaleString()} トークン
          </Hint>
        )}
      </View>
      {toolProviders.length === 0 && (
        <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: th.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10 }}>
          <Text style={{ fontSize: 14, lineHeight: 20, color: th.subtle }}>
            まだ登録されていません。
            <Text style={{ color: th.link }} onPress={() => openSettings("/settings/tools")}>
              設定の「道具」
            </Text>
            から追加できます。
          </Text>
        </View>
      )}
      {toolProviders.map((p) => {
        const sel = chosen(p.id);
        const names = shown(p).map((t) => t.name);
        const missing = sel.filter((n) => !names.includes(n));
        const isOpen = open[p.id] ?? sel.length > 0;
        const all = names.every((n) => sel.includes(n));
        return (
          <View key={p.id} style={{ borderWidth: 1, borderColor: th.cardBorder, borderRadius: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
              <Pressable
                onPress={() => setOpen({ ...open, [p.id]: !isOpen })}
                accessibilityState={{ expanded: isOpen }}
                style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}
              >
                <ChevronRight size={14} color={th.text} style={{ transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }} />
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "500", color: th.text }}>
                  {p.name}
                </Text>
                <Hint small>
                  {sel.length}/{names.length}
                </Hint>
                {!p.enabled && <Text style={amber}>無効になっています</Text>}
                {p.login && p.login.state !== "ok" && <Text style={amber}>ログインが必要</Text>}
              </Pressable>
              {isOpen && names.length > 0 && (
                <Pressable hitSlop={6} onPress={() => set(p.id, all ? missing : [...missing, ...names])}>
                  <Text style={{ fontSize: 12, lineHeight: 16, color: th.link }}>{all ? "すべて外す" : "すべて選ぶ"}</Text>
                </Pressable>
              )}
            </View>
            {isOpen && (
              <View style={{ gap: 8, borderTopWidth: 1, borderColor: th.cardBorder, paddingHorizontal: 12, paddingVertical: 10 }}>
                {names.length === 0 && !missing.length && (
                  <Hint>{p.tools.length ? "見せる道具がありません。設定の「道具」で選んでください。" : "道具がありません。設定の「道具」で更新してください。"}</Hint>
                )}
                {shown(p).map((t) => (
                  <View key={t.name}>
                    <Checkbox label={t.label ?? t.name} checked={sel.includes(t.name)} onChange={(on) => set(p.id, on ? [...sel, t.name] : sel.filter((n) => n !== t.name))} />
                    <Text numberOfLines={2} style={{ ...indent, fontSize: 12, lineHeight: 16, color: th.subtle }}>
                      {t.description}
                    </Text>
                    {sel.includes(t.name) && (
                      <View style={{ ...indent, marginTop: 6 }}>
                        <PolicyEditor
                          tool={t}
                          value={policiesOf(p.id)[t.name]}
                          inherit={`共通に合わせる（${describeAction(p.policies?.[t.name], t.defaultAction)}）`}
                          locked={p.policies?.[t.name]?.action === "deny" && !p.policies[t.name]!.rules.length ? "設定の「道具」で、すべての Bot に禁止しています" : undefined}
                          onChange={(v) => setPolicy(p.id, t.name, v)}
                        />
                      </View>
                    )}
                  </View>
                ))}
                {missing.map((n) => (
                  <View key={n}>
                    <Checkbox label={n} checked onChange={() => set(p.id, sel.filter((x) => x !== n))} />
                    <Text style={[amber, indent]}>{p.tools.some((t) => t.name === n) ? "設定の「道具」で、Bot に見せないことにしています" : "見つかりません"}。今は使われません</Text>
                  </View>
                ))}
              </View>
            )}
            {isOpen && p.kind === "command" && sel.length > 0 && (
              <CommandSettingsEditor
                value={value.find((b) => b.providerId === p.id)?.settings ?? {}}
                onChange={(settings) => onChange(value.map((b) => (b.providerId === p.id ? { ...b, settings } : b)))}
                agentId={agentId}
                secrets={secrets}
                onSecrets={onSecrets}
                tools={sel}
              />
            )}
          </View>
        );
      })}
    </View>
  );
}
