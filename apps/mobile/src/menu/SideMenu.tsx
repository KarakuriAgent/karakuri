// 引き出しのメニュー。Web の左メニュー（chat/Sidebar.tsx）と同じ並びと動き
// 最初はメインの Bot・グループ・拡張・チャット。グループを押すと、その中の Bot に切り替わる。下に設定・検索・新しいチャット
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Folder,
  Hand,
  MoreHorizontal,
  OctagonX,
  Pencil,
  Puzzle,
  Search,
  Settings,
  SquarePen,
  SquarePlus,
  Star,
  Trash2,
} from "lucide-react-native";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Modal as RNModal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { anyBotBusy, botMark, searchSidebar, sessionAsking, UNTITLED_CHAT, type BotView, type Session } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Avatar } from "../ui/Avatar";
import { Button, confirmAsk, Input, Modal } from "../ui/kit";
import { Dot } from "../ui/parts";
import { useTheme } from "../ui/theme";
import { GroupForm } from "../bots/GroupForm";
import { AgentForm } from "../settings/AgentForm";

const Ctx = createContext<{ open(): void }>({ open: () => {} });
export const useMenu = () => useContext(Ctx);

/** 今の画面の Bot とチャット */
function current(path: string) {
  const id = (prefix: string) => (path.startsWith(prefix) ? decodeURIComponent(path.slice(prefix.length).split("/")[0] ?? "") : undefined);
  return { botId: id("/b/"), sessionId: id("/c/") };
}

/** 実行中・返事待ち・失敗・新着の印。複数の Bot をまとめて表すこともある */
function StateMark({ bots, hideUnread }: { bots: BotView[]; hideUnread?: boolean }) {
  const t = useTheme();
  const { approvals, questions } = useApp();
  const m = botMark(bots, [...approvals, ...questions], hideUnread);
  return (
    <>
      {m.asking ? <Hand size={14} color={t.warn} accessibilityLabel="返事待ち" /> : m.running ? <ActivityIndicator size="small" color={t.muted} accessibilityLabel="実行中" /> : null}
      {m.failed ? <CircleAlert size={14} color={t.danger} accessibilityLabel="失敗" /> : m.unread ? <Dot color={t.unread} /> : null}
    </>
  );
}

function BotRow({ bot, active, star, label, onGo }: { bot: BotView; active: boolean; star?: boolean; label?: string; onGo(path: string): void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onGo(`/b/${encodeURIComponent(bot.id)}`)} style={({ pressed }) => [s.row, active ? { backgroundColor: t.selected } : pressed && { backgroundColor: t.hover }]}>
      <Avatar agent={bot} size={28} />
      <Text numberOfLines={1} style={[s.rowText, { color: t.text, fontWeight: active ? "600" : "400" }]}>
        {label ?? bot.name}
      </Text>
      {star && <Star size={14} color="#fbbf24" fill="#fbbf24" accessibilityLabel="メイン" />}
      <StateMark bots={[bot]} hideUnread={active} />
    </Pressable>
  );
}

function SessionRow({ session, active, onGo, onMenu }: { session: Session; active: boolean; onGo(path: string): void; onMenu(s: Session): void }) {
  const t = useTheme();
  const { approvals, questions } = useApp();
  const asking = sessionAsking(session.id, [...approvals, ...questions]);
  return (
    <Pressable
      onPress={() => onGo(`/c/${session.id}`)}
      onLongPress={() => onMenu(session)}
      style={({ pressed }) => [s.row, { paddingRight: 4 }, active ? { backgroundColor: t.selected } : pressed && { backgroundColor: t.hover }]}
    >
      {asking && <Hand size={14} color={t.warn} accessibilityLabel="返事待ち" />}
      <Text numberOfLines={1} style={[s.rowText, { color: t.text, fontWeight: active ? "600" : "400" }]}>
        {session.title || UNTITLED_CHAT}
      </Text>
      <Pressable onPress={() => onMenu(session)} hitSlop={8} style={s.more} accessibilityLabel="メニュー">
        <MoreHorizontal size={16} color={t.muted} />
      </Pressable>
    </Pressable>
  );
}

/** チャットの名前の変更と削除。長押しか「…」で開く */
function SessionActions({ session, active, onClose }: { session: Session; active: boolean; onClose(): void }) {
  const t = useTheme();
  const { api } = useClient();
  const { reloadSessions, report } = useApp();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(session.title ?? "");
  const [busy, setBusy] = useState(false);
  const name = session.title || UNTITLED_CHAT;

  const save = async () => {
    if (!title.trim() || title === session.title) return onClose();
    setBusy(true);
    try {
      await api.updateSession(session.id, { title: title.trim() });
      await reloadSessions();
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    onClose();
    if (!(await confirmAsk(`「${name}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
    try {
      await api.deleteSession(session.id);
      await reloadSessions();
      if (active) router.replace("/new");
    } catch (e) {
      report(e);
    }
  };

  if (editing)
    return (
      <Modal
        open
        onClose={onClose}
        title="名前を変更"
        footer={
          <>
            <Button onPress={onClose}>キャンセル</Button>
            <Button variant="primary" loading={busy} disabled={!title.trim()} onPress={() => void save()}>
              保存
            </Button>
          </>
        }
      >
        <Input autoFocus value={title} onChangeText={setTitle} onSubmitEditing={() => void save()} returnKeyType="done" />
      </Modal>
    );
  return (
    <Modal open onClose={onClose} title={name}>
      <View style={{ gap: 2, marginHorizontal: -8 }}>
        <Pressable onPress={() => setEditing(true)} style={({ pressed }) => [s.action, pressed && { backgroundColor: t.hover }]}>
          <Pencil size={16} color={t.text} />
          <Text style={{ fontSize: 15, color: t.text }}>名前を変更</Text>
        </Pressable>
        <Pressable onPress={() => void remove()} style={({ pressed }) => [s.action, pressed && { backgroundColor: t.hover }]}>
          <Trash2 size={16} color={t.danger} />
          <Text style={{ fontSize: 15, color: t.danger }}>削除</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

function Menu({ close, groupId, onGroup }: { close(): void; groupId?: string; onGroup(id: string | undefined): void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { api } = useClient();
  const { bots, groups: unordered, sessions, settings, plugins, toast, report } = useApp();
  const { botId, sessionId } = current(path);
  const pluginPages = plugins.plugins.flatMap((p) => (p.ui?.pages ?? []).filter((pg) => pg.placement === "sidebar" && (pg.kind === "parts" || p.uiEntries?.pages?.[pg.id])).map((pg) => ({ pluginId: p.id, ...pg })));
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<"new-group" | "edit-group" | "new-bot" | null>(null);
  const [acting, setActing] = useState<Session | null>(null);
  const groups = useMemo(() => [...unordered].sort((a, b) => a.order - b.order), [unordered]);
  const group = groups.find((g) => g.id === groupId);
  const main = bots.find((b) => b.id === settings.mainBotId);
  const mainActive = !!main && (path === "/" || botId === main.id);
  /** 開いている Bot の新着は数えない */
  const marked = (list: BotView[]) => list.map((b) => (b.id === botId ? { ...b, state: { ...b.state, unread: false } } : b));
  const busy = anyBotBusy(bots);
  const found = searchSidebar(query, bots, sessions);

  const go = (to: string) => {
    close();
    router.replace(to as never);
  };
  const push = (to: string) => {
    close();
    router.push(to as never);
  };
  const heading = (text: string) => <Text style={[s.heading, { color: t.muted }]}>{text}</Text>;
  const line = <View style={[s.line, { backgroundColor: t.border }]} />;
  const sessionList = (list: Session[]) => list.map((c) => <SessionRow key={c.id} session={c} active={c.id === sessionId} onGo={go} onMenu={setActing} />);
  const stopAll = async () => {
    if (!(await confirmAsk("すべての Bot を止めますか？\n順番待ちのメッセージも取り消されます。", { ok: "止める", destructive: true }))) return;
    try {
      const r = await api.abortAllBots();
      toast(`${r.aborted} 件を止め、${r.cancelled} 件を取り消しました`, "success");
    } catch (e) {
      report(e);
    }
  };

  return (
    <View style={[s.panel, { backgroundColor: t.side, paddingTop: insets.top, paddingBottom: insets.bottom + 8 }]}>
      {found ? (
        <ScrollView contentContainerStyle={{ gap: 2, paddingTop: 16, paddingBottom: 12 }} keyboardShouldPersistTaps="handled" accessibilityLabel="検索結果">
          {found.bots.length > 0 && (
            <View style={{ gap: 2, marginBottom: 14 }}>
              {heading("Bot")}
              {found.bots.map((b) => (
                <BotRow key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onGo={go} />
              ))}
            </View>
          )}
          {found.sessions.length > 0 && (
            <View style={{ gap: 2 }}>
              {heading("チャット")}
              {sessionList(found.sessions)}
            </View>
          )}
          {!found.bots.length && !found.sessions.length && <Text style={[s.empty, { color: t.muted }]}>見つかりませんでした</Text>}
        </ScrollView>
      ) : group ? (
        <>
          <Pressable onPress={() => onGroup(undefined)} style={({ pressed }) => [s.row, { marginTop: 12 }, pressed && { backgroundColor: t.hover }]}>
            <ChevronLeft size={20} color={t.label} />
            <Text style={[s.rowText, { color: t.label }]}>戻る</Text>
            <StateMark bots={marked(bots.filter((b) => b.groupId !== group.id)).map((b) => ({ ...b, state: { ...b.state, running: false, waiting: 0 } }))} />
          </Pressable>
          <ScrollView contentContainerStyle={{ gap: 2, paddingBottom: 12 }} accessibilityLabel={group.name}>
            <View style={s.groupHead}>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: 20, fontWeight: "700", color: t.text }}>
                {group.name}
              </Text>
              <Pressable onPress={() => setForm("edit-group")} hitSlop={6} style={s.roundSmall} accessibilityLabel="グループを編集">
                <Pencil size={16} color={t.muted} />
              </Pressable>
            </View>
            {bots
              .filter((b) => b.groupId === group.id)
              .sort((a, b) => Number(b.id === main?.id) - Number(a.id === main?.id) || a.name.localeCompare(b.name, "ja"))
              .map((b) => (
                <BotRow key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onGo={go} />
              ))}
            <Pressable onPress={() => setForm("new-bot")} style={({ pressed }) => [s.row, pressed && { backgroundColor: t.hover }]}>
              <SquarePlus size={20} color={t.muted} style={s.icon} />
              <Text style={[s.rowText, { color: t.muted }]}>Bot を追加</Text>
            </Pressable>
          </ScrollView>
        </>
      ) : (
        <ScrollView contentContainerStyle={{ gap: 2, paddingBottom: 12 }}>
          <Text numberOfLines={1} style={[s.title, { color: t.text }]}>
            {main?.name ?? "karakuri"}
          </Text>
          {main ? (
            <BotRow bot={main} label="メインチャット" active={mainActive} onGo={go} />
          ) : (
            <Pressable onPress={() => go("/")} style={({ pressed }) => [s.row, pressed && { backgroundColor: t.hover }]}>
              <Star size={20} color={t.muted} style={s.icon} />
              <Text style={[s.rowText, { color: t.muted }]}>メインの Bot を設定</Text>
            </Pressable>
          )}
          {line}
          {heading("グループ")}
          {groups.map((g) => (
            <Pressable key={g.id} onPress={() => onGroup(g.id)} style={({ pressed }) => [s.row, pressed && { backgroundColor: t.hover }]}>
              <Folder size={20} color={t.text} style={s.icon} />
              <Text numberOfLines={1} style={[s.rowText, { color: t.text }]}>
                {g.name}
              </Text>
              {/* メインの Bot の印は、上の「メインチャット」に出ている */}
              <StateMark bots={marked(bots.filter((b) => b.groupId === g.id && b.id !== main?.id))} />
              <ChevronRight size={16} color={t.placeholder} />
            </Pressable>
          ))}
          <Pressable onPress={() => setForm("new-group")} style={({ pressed }) => [s.row, pressed && { backgroundColor: t.hover }]}>
            <SquarePlus size={20} color={t.muted} style={s.icon} />
            <Text style={[s.rowText, { color: t.muted }]}>グループを作成</Text>
          </Pressable>
          {pluginPages.length > 0 && (
            <>
              {line}
              {heading("拡張")}
              {pluginPages.map((pg) => {
                const to = `/p/${encodeURIComponent(pg.pluginId)}/${encodeURIComponent(pg.id)}`;
                const active = path === to;
                return (
                  <Pressable key={to} onPress={() => push(to)} style={({ pressed }) => [s.row, active ? { backgroundColor: t.selected } : pressed && { backgroundColor: t.hover }]}>
                    <Puzzle size={20} color={t.text} style={s.icon} />
                    <Text numberOfLines={1} style={[s.rowText, { color: t.text, fontWeight: active ? "600" : "400" }]}>
                      {pg.label}
                    </Text>
                  </Pressable>
                );
              })}
            </>
          )}
          {line}
          {heading("チャット")}
          {sessionList(sessions)}
          {sessions.length === 0 && <Text style={[s.empty, { color: t.muted }]}>まだチャットはありません</Text>}
        </ScrollView>
      )}
      {busy && (
        <Pressable onPress={() => void stopAll()} style={({ pressed }) => [s.row, { marginBottom: 4 }, pressed && { backgroundColor: t.hover }]}>
          <OctagonX size={16} color={t.danger} />
          <Text style={[s.rowText, { color: t.danger }]}>すべての Bot を止める</Text>
        </Pressable>
      )}
      <View style={s.bottom}>
        <Pressable onPress={() => push("/settings")} style={[s.round, { backgroundColor: t.surface2 }]} accessibilityLabel="設定">
          <Settings size={20} color={t.text} />
        </Pressable>
        <View style={[s.search, { backgroundColor: t.surface2 }]}>
          <Search size={16} color={t.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="検索"
            placeholderTextColor={t.muted}
            accessibilityLabel="Bot とチャットを検索"
            returnKeyType="search"
            style={{ flex: 1, minWidth: 0, fontSize: 15, color: t.text, paddingVertical: 0 }}
          />
        </View>
        <Pressable onPress={() => go("/new")} style={[s.round, { backgroundColor: t.surface2 }]} accessibilityLabel="新しいチャット">
          <SquarePen size={20} color={t.text} />
        </Pressable>
      </View>
      {form === "new-group" && <GroupForm onClose={() => setForm(null)} onSaved={(g) => onGroup(g.id)} />}
      {form === "edit-group" && group && <GroupForm initial={group} onClose={() => setForm(null)} onDeleted={() => onGroup(undefined)} />}
      {/* 作ると、その Bot の会話に移る。移ったら引き出しは閉じる */}
      {form === "new-bot" && group && <AgentForm kind="bot" groupId={group.id} onClose={() => setForm(null)} />}
      {acting && <SessionActions session={acting} active={acting.id === sessionId} onClose={() => setActing(null)} />}
    </View>
  );
}

export function MenuProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { bots, settings } = useApp();
  const [visible, setVisible] = useState(false);
  // 開いているグループ。最初に開いたときだけ今の Bot に合わせ、その後はユーザーが選んだときだけ変える
  const [groupId, setGroupId] = useState<string>();
  const chosen = useRef(false);
  const value = useMemo(
    () => ({
      open: () => {
        if (!chosen.current) {
          chosen.current = true;
          const { botId } = current(path);
          setGroupId(botId && botId !== settings.mainBotId ? bots.find((b) => b.id === botId)?.groupId : undefined);
        }
        setVisible(true);
      },
    }),
    [path, bots, settings.mainBotId],
  );
  // 別の画面に移ったら閉じる（Bot を作ったときなど）
  useEffect(() => setVisible(false), [path]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <RNModal visible={visible} transparent animationType="fade" onRequestClose={() => setVisible(false)}>
        <View style={s.overlay}>
          <Menu close={() => setVisible(false)} groupId={groupId} onGroup={setGroupId} />
          <Pressable style={s.backdrop} onPress={() => setVisible(false)} accessibilityLabel="メニューを閉じる" />
        </View>
      </RNModal>
    </Ctx.Provider>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, flexDirection: "row" },
  panel: { width: "82%", maxWidth: 360, paddingHorizontal: 10 },
  backdrop: { flex: 1, backgroundColor: "#0007" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, minHeight: 44 },
  rowText: { flex: 1, fontSize: 15 },
  icon: { marginHorizontal: 4 },
  more: { padding: 6, borderRadius: 6 },
  heading: { paddingHorizontal: 12, paddingBottom: 4, fontSize: 12, fontWeight: "500" },
  title: { paddingHorizontal: 12, paddingTop: 24, paddingBottom: 20, fontSize: 24, fontWeight: "700" },
  groupHead: { flexDirection: "row", alignItems: "center", paddingVertical: 12, paddingLeft: 12 },
  roundSmall: { padding: 10, borderRadius: 999 },
  line: { height: StyleSheet.hairlineWidth, marginHorizontal: 12, marginVertical: 16 },
  empty: { paddingHorizontal: 12, paddingVertical: 4, fontSize: 14 },
  action: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 8, paddingVertical: 12, borderRadius: 8 },
  bottom: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 8 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  search: { flex: 1, minWidth: 0, height: 44, borderRadius: 22, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
});
