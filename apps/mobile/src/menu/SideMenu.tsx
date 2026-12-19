// 引き出しのメニュー。Web の左メニューと同じ並び（メインの Bot、グループと Bot、チャットの履歴、設定）
import { Puzzle, Settings, SquarePen } from "lucide-react-native";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { BotView } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { Avatar } from "../ui/Avatar";
import { Dot, Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";

const Ctx = createContext<{ open(): void }>({ open: () => {} });
export const useMenu = () => useContext(Ctx);

function BotRow({ bot, onGo, current }: { bot: BotView; onGo(path: string): void; current: boolean }) {
  const t = useTheme();
  const { approvals } = useApp();
  const waiting = approvals.some((a) => a.agentId === bot.id);
  return (
    <Pressable onPress={() => onGo(`/b/${bot.id}`)} style={[s.row, current && { backgroundColor: t.selected }]}>
      <Avatar agent={bot} size={26} />
      <Text numberOfLines={1} style={[s.rowText, { color: t.text }]}>
        {bot.name}
      </Text>
      {bot.state.running ? <ActivityIndicator size="small" /> : null}
      {waiting ? <Dot color={t.warn} /> : bot.state.error ? <Text style={{ color: t.danger }}>!</Text> : bot.state.unread ? <Dot color={t.unread} /> : null}
    </Pressable>
  );
}

function Menu({ close }: { close(): void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { bots, groups, sessions, settings, plugins } = useApp();
  const pluginPages = plugins.plugins.flatMap((p) => (p.ui?.pages ?? []).filter((pg) => pg.placement === "sidebar" && (pg.kind === "parts" || p.uiEntries?.pages?.[pg.id])).map((pg) => ({ pluginId: p.id, ...pg })));
  const go = (to: string) => {
    close();
    router.replace(to as never);
  };
  const main = bots.find((b) => b.id === settings.mainBotId);
  const chats = useMemo(() => sessions.filter((x) => x.kind === "chat").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 50), [sessions]);
  const ordered = [...groups].sort((a, b) => a.order - b.order);

  return (
    <View style={[s.panel, { backgroundColor: t.side, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]}>
      <ScrollView contentContainerStyle={{ gap: 4 }}>
        <Pressable onPress={() => go("/new")} style={[s.row, { borderColor: t.border, borderWidth: 1, marginBottom: 8 }]}>
          <SquarePen size={17} color={t.text} />
          <Text style={{ color: t.text, fontWeight: "600" }}>新しいチャット</Text>
        </Pressable>
        {main && <BotRow bot={main} onGo={go} current={path === "/" || path === `/b/${main.id}`} />}
        {ordered.map((g) => {
          const members = bots.filter((b) => b.groupId === g.id && b.id !== main?.id);
          if (!members.length) return null;
          return (
            <View key={g.id} style={{ gap: 2, marginTop: 10 }}>
              <Muted style={s.section}>{g.name}</Muted>
              {members.map((b) => (
                <BotRow key={b.id} bot={b} onGo={go} current={path === `/b/${b.id}`} />
              ))}
            </View>
          );
        })}
        {pluginPages.length > 0 && (
          <View style={{ gap: 2, marginTop: 14 }}>
            <Muted style={s.section}>拡張</Muted>
            {pluginPages.map((pg) => {
              const to = `/p/${encodeURIComponent(pg.pluginId)}/${encodeURIComponent(pg.id)}`;
              return (
                <Pressable
                  key={to}
                  onPress={() => {
                    close();
                    router.push(to as never);
                  }}
                  style={[s.row, path === to && { backgroundColor: t.selected }]}
                >
                  <Puzzle size={17} color={t.label} />
                  <Text numberOfLines={1} style={[s.rowText, { color: t.text }]}>
                    {pg.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {chats.length > 0 && (
          <View style={{ gap: 2, marginTop: 14 }}>
            <Muted style={s.section}>チャット</Muted>
            {chats.map((c) => (
              <Pressable key={c.id} onPress={() => go(`/c/${c.id}`)} style={[s.row, path === `/c/${c.id}` && { backgroundColor: t.selected }]}>
                <Text numberOfLines={1} style={[s.rowText, { color: t.text }]}>
                  {c.title ?? "無題のチャット"}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
      <Pressable
        onPress={() => {
          close();
          router.push("/settings");
        }}
        style={[s.row, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.border }]}
      >
        <Settings size={17} color={t.label} />
        <Text style={{ color: t.text }}>設定</Text>
      </Pressable>
    </View>
  );
}

export function MenuProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  const value = useMemo(() => ({ open: () => setVisible(true) }), []);
  return (
    <Ctx.Provider value={value}>
      {children}
      <Modal visible={visible} transparent animationType="fade" onRequestClose={() => setVisible(false)}>
        <View style={s.overlay}>
          <Menu close={() => setVisible(false)} />
          <Pressable style={s.backdrop} onPress={() => setVisible(false)} accessibilityLabel="メニューを閉じる" />
        </View>
      </Modal>
    </Ctx.Provider>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, flexDirection: "row" },
  panel: { width: "82%", maxWidth: 360, paddingHorizontal: 10 },
  backdrop: { flex: 1, backgroundColor: "#0007" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 10 },
  rowText: { flex: 1, fontSize: 15 },
  section: { paddingHorizontal: 10, fontSize: 12 },
});
