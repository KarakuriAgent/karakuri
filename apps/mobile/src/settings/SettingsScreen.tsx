// 設定の画面。Web の settings/SettingsPage.tsx をスマホの幅で見たときと同じ形にする
// （上に「会話に戻る」と、横に流れる項目の並び。下に見出しと中身）。項目を変えても画面は積まず、その場で入れ替える
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { router, useNavigation } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowLeft, Puzzle } from "lucide-react-native";
import { hasSettingsTab, SETTINGS_PAGE_ID } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { PartsView } from "../plugins/PartsView";
import { PluginFrame } from "../plugins/PluginFrame";
import { useTheme } from "../ui/theme";
import { TAB_VIEWS } from "./index";
import { SettingsNav, type Where } from "./nav";
import { TABS } from "./tabs";

/** 「会話に戻る」。上に積まれた設定の画面を、まとめて閉じる（Web の backToChat） */
function useBackToChat() {
  const nav = useNavigation();
  return () => {
    const routes = (nav.getState()?.routes ?? []) as { name: string }[];
    let n = 0;
    for (let i = routes.length - 1; i >= 0 && routes[i]!.name.startsWith("settings"); i--) n++;
    if (n > 0 && n < routes.length) router.dismiss(n);
    else router.replace("/");
  };
}

export function SettingsScreen({ tab: initialTab, pluginId: initialPlugin }: Where) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { toolProviders, plugins, voiceStatus, reloadConfig, report } = useApp();
  const [where, setWhere] = useState<Where>({ tab: initialTab, pluginId: initialPlugin });
  useEffect(() => setWhere({ tab: initialTab, pluginId: initialPlugin }), [initialTab, initialPlugin]);
  const backToChat = useBackToChat();
  // ログイン切れなど、画面の外で変わったものも出す
  useEffect(() => void reloadConfig().catch(report), [reloadConfig, report]);

  const loginNeeded = toolProviders.some((p) => p.enabled && p.login?.state === "required");
  const pluginProblem = !!plugins.configError || plugins.plugins.some((p) => p.status === "failed" || p.status === "degraded");
  const voiceProblem = !!voiceStatus?.enabled && !voiceStatus.connected;
  const warn: Partial<Record<string, string>> = {
    voice: voiceProblem ? "speech.cpp に接続できません" : undefined,
    tools: loginNeeded ? "ログインが必要なものがあります" : undefined,
    plugins: pluginProblem ? "エラーのあるプラグインがあります" : undefined,
  };
  const pluginTabs = plugins.plugins.filter(hasSettingsTab);
  const activePlugin = where.tab === "plugin" && where.pluginId ? pluginTabs.find((p) => p.id === where.pluginId) : undefined;
  const current = where.tab !== "plugin" ? TABS.find((x) => x.id === where.tab) : undefined;
  const Body = current ? TAB_VIEWS[current.id] : undefined;

  // 選んだ項目が、横の並びの見えるところに来るようにする
  const navRef = useRef<ScrollViewInstance>(null);
  const xs = useRef<Record<string, number>>({});
  const key = where.tab === "plugin" ? `plugin:${where.pluginId}` : where.tab;
  const reveal = (k: string) => {
    const x = xs.current[k];
    if (x !== undefined) navRef.current?.scrollTo({ x: Math.max(0, x - 12), animated: false });
  };
  useEffect(() => reveal(key), [key]);

  const item = (k: string, label: string, Icon: typeof Puzzle, selected: boolean, onPress: () => void, dot?: string) => (
    <Pressable
      key={k}
      onPress={onPress}
      onLayout={(e) => {
        xs.current[k] = e.nativeEvent.layout.x;
        if (k === key) reveal(k);
      }}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      style={({ pressed }) => [s.item, selected ? { backgroundColor: t.navSelected } : pressed && { backgroundColor: t.navHover }]}
    >
      <Icon size={16} color={selected ? t.text : t.navText} />
      <Text style={[s.itemText, { color: selected ? t.text : t.navText, fontWeight: selected ? "500" : "400" }]}>{label}</Text>
      {dot ? <View style={s.dot} accessibilityLabel={dot} /> : null}
    </Pressable>
  );

  return (
    <SettingsNav.Provider value={setWhere}>
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <View style={[s.aside, { paddingTop: insets.top, backgroundColor: t.nav, borderColor: t.cardBorder }]}>
          <View style={{ padding: 12 }}>
            <Pressable onPress={backToChat} style={({ pressed }) => [s.back, pressed && { backgroundColor: t.navHover }]} accessibilityRole="button">
              <ArrowLeft size={16} color={t.muted} />
              <Text style={{ fontSize: 14, lineHeight: 20, color: t.muted }}>会話に戻る</Text>
            </Pressable>
          </View>
          <ScrollView ref={navRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.nav}>
            {TABS.map((x) => item(x.id, x.label, x.icon as typeof Puzzle, x.id === where.tab, () => setWhere({ tab: x.id }), warn[x.id]))}
            {pluginTabs.map((p) =>
              item(`plugin:${p.id}`, p.ui!.settingsTab!.label, Puzzle, where.tab === "plugin" && where.pluginId === p.id, () => setWhere({ tab: "plugin", pluginId: p.id })),
            )}
          </ScrollView>
        </View>
        {where.tab === "plugin" ? (
          activePlugin ? (
            <View style={{ flex: 1, paddingBottom: insets.bottom }}>
              <View style={[s.pluginHead, { borderColor: t.cardBorder }]}>
                <Text style={[s.h1, { color: t.text }]}>{activePlugin.ui!.settingsTab!.label}</Text>
                <Text style={{ marginTop: 2, fontSize: 12, lineHeight: 16, color: t.subtle }}>
                  プラグイン：{activePlugin.name} (v{activePlugin.version})
                </Text>
              </View>
              <View style={{ flex: 1, minHeight: 0 }}>
                {activePlugin.ui!.settingsTab!.kind === "parts" ? (
                  <PartsView key={activePlugin.id} pluginId={activePlugin.id} pageId={SETTINGS_PAGE_ID} />
                ) : (
                  <PluginFrame key={activePlugin.id} pluginId={activePlugin.id} entryPath={activePlugin.uiEntries!.settingsTab!} title={activePlugin.ui!.settingsTab!.label} placement="settings" />
                )}
              </View>
            </View>
          ) : (
            <Main>
              <Text style={{ fontSize: 14, lineHeight: 20, color: t.subtle }}>このプラグインの設定画面は見つかりません。</Text>
            </Main>
          )
        ) : current ? (
          <Main key={current.id}>
            <Text style={[s.h1, { color: t.text }]}>{current.label}</Text>
            <Text style={[s.desc, { color: t.subtle }]}>{current.desc}</Text>
            {Body ? <Body /> : <Text style={{ fontSize: 14, color: t.subtle }}>この画面は、まだアプリにありません。Web の設定で変えてください。</Text>}
          </Main>
        ) : (
          <Main>
            <Text style={{ fontSize: 14, lineHeight: 20, color: t.subtle }}>この設定は見つかりません。</Text>
          </Main>
        )}
      </View>
    </SettingsNav.Provider>
  );
}

/** Web の main（px-4 py-8 で縦に流れる） */
function Main({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.main, { paddingBottom: 32 + insets.bottom }]} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  aside: { borderBottomWidth: 1 },
  back: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  nav: { flexDirection: "row", gap: 4, paddingHorizontal: 12, paddingBottom: 12 },
  item: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  itemText: { fontSize: 14, lineHeight: 20 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#f59e0b" },
  main: { paddingHorizontal: 16, paddingTop: 32 },
  h1: { fontSize: 20, lineHeight: 28, fontWeight: "600", letterSpacing: -0.5 },
  desc: { marginTop: 4, marginBottom: 24, fontSize: 14, lineHeight: 20 },
  pluginHead: { paddingHorizontal: 16, paddingVertical: 16, borderBottomWidth: 1 },
});
