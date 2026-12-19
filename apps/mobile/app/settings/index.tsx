// 設定の一覧（Web の設定の左の並び）
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { ChevronRight, Puzzle } from "lucide-react-native";
import { hasSettingsTab } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { Page } from "../../src/settings/Page";
import { TABS } from "../../src/settings/tabs";
import { useTheme } from "../../src/ui/theme";

export default function SettingsIndex() {
  const t = useTheme();
  const { toolProviders, plugins, voiceStatus, reloadConfig, report } = useApp();
  // ログイン切れなど、画面の外で変わったものも出す
  useEffect(() => void reloadConfig().catch(report), [reloadConfig, report]);
  const warn: Partial<Record<string, string>> = {
    voice: voiceStatus?.enabled && !voiceStatus.connected ? "speech.cpp に接続できません" : undefined,
    tools: toolProviders.some((p) => p.enabled && p.login?.state === "required") ? "ログインが必要なものがあります" : undefined,
    plugins: plugins.configError || plugins.plugins.some((p) => p.status === "failed" || p.status === "degraded") ? "エラーのあるプラグインがあります" : undefined,
  };
  const pluginTabs = plugins.plugins.filter(hasSettingsTab);
  return (
    <Page title="設定" fallback="/">
      <View style={[s.list, { borderColor: t.cardBorder }]}>
        {TABS.map((tab, i) => (
          <Pressable
            key={tab.id}
            onPress={() => router.push(`/settings/${tab.id}`)}
            style={({ pressed }) => [s.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.cardBorder }, pressed && { backgroundColor: t.hover }]}
          >
            <tab.icon size={18} color={t.label} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, color: t.text }}>{tab.label}</Text>
              {warn[tab.id] ? <Text style={{ fontSize: 12, color: t.warn }}>{warn[tab.id]}</Text> : null}
            </View>
            {warn[tab.id] ? <View style={[s.dot, { backgroundColor: "#f59e0b" }]} /> : null}
            <ChevronRight size={16} color={t.muted} />
          </Pressable>
        ))}
      </View>
      {pluginTabs.length > 0 && (
        <View style={[s.list, { borderColor: t.cardBorder }]}>
          {pluginTabs.map((p, i) => (
            <Pressable
              key={p.id}
              onPress={() => router.push(`/settings/plugin/${encodeURIComponent(p.id)}`)}
              style={({ pressed }) => [s.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.cardBorder }, pressed && { backgroundColor: t.hover }]}
            >
              <Puzzle size={18} color={t.label} />
              <Text style={{ flex: 1, fontSize: 15, color: t.text }}>{p.ui!.settingsTab!.label}</Text>
              <ChevronRight size={16} color={t.muted} />
            </Pressable>
          ))}
        </View>
      )}
    </Page>
  );
}

const s = StyleSheet.create({
  list: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
