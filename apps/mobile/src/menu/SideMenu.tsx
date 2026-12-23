// 左のメニュー。Web の左メニュー（chat/Sidebar.tsx）と同じ並び・見た目・動き
// 最初はメインの Bot・グループの代表・グループ・拡張・チャット。グループを押すと、その中の Bot に切り替わる。下に設定・検索・新しいチャット
// 開くときは、メニューを後ろに置いたまま、画面を右にずらす（Web のスマホと同じ。重ねるのではない）
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Eye,
  EyeOff,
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
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type HostInstance,
} from "react-native";
import { router, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { anyBotBusy, botsAsking, groupLeads, groupMembers, initialGroupId, hitPath, hitSpeaker, hitTime, searchSidebar, sessionAsking, UNTITLED_CHAT, visibleSessions, type BotView, type ConversationHit, type Session } from "@karakuri/client";
import { useApp, useClient, useConversationSearch } from "@karakuri/client/react";
import { Avatar } from "../ui/Avatar";
import { confirmAsk } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { GroupForm } from "../bots/GroupForm";
import { AgentForm } from "../settings/AgentForm";
import { MARK, useMenuColors } from "./colors";

const Ctx = createContext<{ open(): void; close(): void }>({ open: () => {}, close: () => {} });
export const useMenu = () => useContext(Ctx);

/** 今の画面の Bot とチャット */
function current(path: string) {
  const id = (prefix: string) => (path.startsWith(prefix) ? decodeURIComponent(path.slice(prefix.length).split("/")[0] ?? "") : undefined);
  return { botId: id("/b/"), sessionId: id("/c/") };
}

const Asking = () => <Hand size={14} color={MARK.asking} accessibilityLabel="返事待ち" />;

/** 実行中・返事待ち・失敗・新着の印。複数の Bot をまとめて表すこともある */
function StateMark({ bots, hideUnread }: { bots: BotView[]; hideUnread?: boolean }) {
  const c = useMenuColors();
  const { approvals, questions } = useApp();
  const asking = botsAsking(bots, [...approvals, ...questions]);
  const unread = !hideUnread && bots.some((b) => b.state.unread);
  const failed = unread && bots.some((b) => b.state.unread && b.state.error);
  return (
    <>
      {asking ? <Asking /> : bots.some((b) => b.state.running || b.state.waiting > 0) ? <ActivityIndicator size={14} color={c.faint} accessibilityLabel="実行中" /> : null}
      {failed ? (
        <CircleAlert size={14} color={MARK.failed} accessibilityLabel="失敗" />
      ) : unread ? (
        <View style={s.dot} accessibilityRole="image" accessibilityLabel="新着" />
      ) : null}
    </>
  );
}

/** 行の地の色。選んでいる行・押している行 */
function useRowBg() {
  const c = useMenuColors();
  return (active: boolean, pressed: boolean) => (active ? { backgroundColor: c.active } : pressed ? { backgroundColor: c.press } : null);
}

function BotRow({ bot, active, star, note, onGo }: { bot: BotView; active: boolean; star?: boolean; note?: string; onGo(path: string): void }) {
  const t = useTheme();
  const c = useMenuColors();
  const bg = useRowBg();
  return (
    <Pressable
      onPress={() => onGo(`/b/${encodeURIComponent(bot.id)}`)}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [s.row, bg(active, pressed)]}
    >
      <Avatar agent={bot} size={28} />
      <Text numberOfLines={1} style={[s.rowText, { color: active ? t.text : c.item, fontWeight: active ? "500" : "400" }]}>
        {bot.name}
      </Text>
      {note && (
        <Text numberOfLines={1} style={[s.rowNote, { color: c.muted }]}>
          {note}
        </Text>
      )}
      {star && <Star size={14} color={MARK.star} fill={MARK.star} accessibilityLabel="メイン" />}
      <StateMark bots={[bot]} hideUnread={active} />
    </Pressable>
  );
}

/** 会話の中身の検索結果。押すと、その発言の位置まで飛ぶ */
function HitRow({ hit, onGo }: { hit: ConversationHit; onGo(path: string): void }) {
  const c = useMenuColors();
  const bg = useRowBg();
  return (
    <Pressable onPress={() => onGo(hitPath(hit))} style={({ pressed }) => [s.hit, bg(false, pressed)]} accessibilityRole="link" accessibilityLabel={`${hit.title}、${hitSpeaker(hit)}：${hit.snippet}`}>
      <View style={s.hitHead}>
        <Text numberOfLines={1} style={[s.hitMeta, { flexShrink: 1, color: c.muted }]}>
          {hit.title}
        </Text>
        <Text style={[s.hitMeta, { color: c.muted }]}>{hitTime(hit)}</Text>
      </View>
      <Text numberOfLines={2} style={[s.hitText, { color: c.item }]}>
        <Text style={{ color: c.muted }}>{hitSpeaker(hit)}：</Text>
        {hit.snippet}
      </Text>
    </Pressable>
  );
}

/** チャットの行。押している間に「…」の小さなメニューか、名前の入力欄になる */
function SessionRow({
  session,
  active,
  menuOpen,
  editing,
  onGo,
  onMenu,
  onEditEnd,
}: {
  session: Session;
  active: boolean;
  menuOpen: boolean;
  editing: boolean;
  onGo(path: string): void;
  onMenu(s: Session, row: HostInstance | null): void;
  onEditEnd(): void;
}) {
  const t = useTheme();
  const c = useMenuColors();
  const bg = useRowBg();
  const { api } = useClient();
  const { approvals, questions, reloadSessions, report } = useApp();
  const asking = sessionAsking(session.id, [...approvals, ...questions]);
  const ref = useRef<HostInstance>(null);
  const [title, setTitle] = useState(session.title ?? "");
  useEffect(() => {
    if (editing) setTitle(session.title ?? "");
  }, [editing, session.title]);

  const save = async () => {
    onEditEnd();
    if (title.trim() && title !== session.title) {
      try {
        await api.updateSession(session.id, { title: title.trim() });
        await reloadSessions();
      } catch (e) {
        report(e);
      }
    }
  };

  if (editing)
    return (
      <TextInput
        autoFocus
        value={title}
        onChangeText={setTitle}
        onBlur={() => void save()}
        onSubmitEditing={() => void save()}
        returnKeyType="done"
        style={[s.edit, { backgroundColor: c.editBg, borderColor: c.editRing, color: t.text }]}
      />
    );
  return (
    <View ref={ref} collapsable={false}>
      <Pressable
        onPress={() => onGo(`/c/${session.id}`)}
        onLongPress={() => onMenu(session, ref.current)}
        accessibilityState={{ selected: active }}
        style={({ pressed }) => [s.row, s.sessionRow, bg(active, pressed)]}
      >
        {asking && <Asking />}
        <Text numberOfLines={1} style={[s.rowText, { color: active ? t.text : c.item, fontWeight: active ? "500" : "400" }]}>
          {session.title || UNTITLED_CHAT}
        </Text>
      </Pressable>
      {/* Web と同じく、「…」は開いているチャットにだけ出す（長押しでも開く） */}
      {(active || menuOpen) && (
        <View style={s.moreWrap} pointerEvents="box-none">
          <Pressable onPress={() => onMenu(session, ref.current)} hitSlop={8} style={({ pressed }) => [s.more, pressed && { backgroundColor: c.moreHover }]} accessibilityLabel="メニュー">
            <MoreHorizontal size={16} color={c.muted} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** 「…」から開く小さなメニュー。行の右下に出す（Web の absolute top-8 right-0 w-36） */
function SessionPopover({ at, active, onClose, onRename }: { at: { session: Session; top: number; right: number }; active: boolean; onClose(): void; onRename(): void }) {
  const t = useTheme();
  const c = useMenuColors();
  const { api } = useClient();
  const { reloadSessions, report } = useApp();
  const name = at.session.title || UNTITLED_CHAT;
  const toggleNsfw = async () => {
    onClose();
    try {
      await api.updateSession(at.session.id, { nsfw: !at.session.nsfw });
      await reloadSessions();
    } catch (e) {
      report(e);
    }
  };
  const remove = async () => {
    onClose();
    if (!(await confirmAsk(`「${name}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
    try {
      await api.deleteSession(at.session.id);
      await reloadSessions();
      if (active) router.replace("/new");
    } catch (e) {
      report(e);
    }
  };
  return (
    <>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="閉じる" />
      <View style={[s.pop, { top: at.top, left: at.right - 144, backgroundColor: c.popBg, borderColor: c.popBorder }]}>
        <Pressable
          onPress={() => {
            onClose();
            onRename();
          }}
          style={({ pressed }) => [s.popItem, pressed && { backgroundColor: c.popPress }]}
        >
          <Pencil size={14} color={t.text} />
          <Text style={[s.popText, { color: t.text }]}>名前を変更</Text>
        </Pressable>
        <Pressable onPress={() => void toggleNsfw()} style={({ pressed }) => [s.popItem, pressed && { backgroundColor: c.popPress }]}>
          {at.session.nsfw ? <Eye size={14} color={t.text} /> : <EyeOff size={14} color={t.text} />}
          <Text style={[s.popText, { color: t.text }]}>{at.session.nsfw ? "NSFW を解除" : "NSFW にする"}</Text>
        </Pressable>
        <Pressable onPress={() => void remove()} style={({ pressed }) => [s.popItem, pressed && { backgroundColor: c.popDangerPress }]}>
          <Trash2 size={14} color={c.popDanger} />
          <Text style={[s.popText, { color: c.popDanger }]}>削除</Text>
        </Pressable>
      </View>
    </>
  );
}

function Menu({ open, close, groupId, onGroup }: { open: boolean; close(): void; groupId?: string; onGroup(id: string | undefined): void }) {
  const t = useTheme();
  const c = useMenuColors();
  const bg = useRowBg();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { api } = useClient();
  const { bots, groups: unordered, sessions: allSessions, showNsfw, setShowNsfw, settings, plugins, toast, report } = useApp();
  const sessions = visibleSessions(allSessions, showNsfw);
  const { botId, sessionId } = current(path);
  const pluginPages = plugins.plugins.flatMap((p) => (p.ui?.pages ?? []).filter((pg) => pg.placement === "sidebar" && (pg.kind === "parts" || p.uiEntries?.pages?.[pg.id])).map((pg) => ({ pluginId: p.id, ...pg })));
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<"new-group" | "edit-group" | "new-bot" | null>(null);
  const [acting, setActing] = useState<{ session: Session; top: number; right: number } | null>(null);
  const [editing, setEditing] = useState<string>();
  const root = useRef<HostInstance>(null);
  const groups = useMemo(() => [...unordered].sort((a, b) => a.order - b.order), [unordered]);
  const group = groups.find((g) => g.id === groupId);
  const main = bots.find((b) => b.id === settings.mainBotId);
  const mainActive = !!main && (path === "/" || botId === main.id);
  const leads = groupLeads(groups, bots);
  /** 最初のメニューの上に出している Bot。グループの行の印には重ねて出さない */
  const pinned = new Set([main?.id, ...leads.map((l) => l.bot.id)]);
  /** 開いている Bot の新着は数えない */
  const marked = (list: BotView[]) => list.map((b) => (b.id === botId ? { ...b, state: { ...b.state, unread: false } } : b));
  const busy = anyBotBusy(bots);
  const found = searchSidebar(query, bots, sessions);
  const content = useConversationSearch(query, showNsfw);
  // 閉じたら、チャットの小さなメニューと名前の入力も閉じる
  useEffect(() => {
    if (open) return;
    setActing(null);
    setEditing(undefined);
  }, [open]);

  const go = (to: string) => {
    close();
    router.replace(to as never);
  };
  const push = (to: string) => {
    close();
    router.push(to as never);
  };
  /** 行の位置を測って、その右下に小さなメニューを出す */
  const openMenu = (session: Session, row: HostInstance | null) => {
    if (!row || !root.current) return;
    row.measureInWindow((x, y, w) => root.current?.measureInWindow((rx, ry) => setActing({ session, top: y - ry + 32, right: x - rx + w })));
  };
  const heading = (text: string) => <Text style={s.heading}>{text}</Text>;
  const line = <View style={[s.line, { backgroundColor: c.line }]} />;
  const sessionList = (list: Session[]) => (
    <View style={s.list}>
      {list.map((x) => (
        <SessionRow
          key={x.id}
          session={x}
          active={x.id === sessionId}
          menuOpen={acting?.session.id === x.id}
          editing={editing === x.id}
          onGo={go}
          onMenu={openMenu}
          onEditEnd={() => setEditing(undefined)}
        />
      ))}
    </View>
  );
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
    <View ref={root} collapsable={false} style={[s.panel, { backgroundColor: c.bg, paddingTop: insets.top }]}>
      {found ? (
        <ScrollView style={s.nav} contentContainerStyle={s.found} keyboardShouldPersistTaps="handled" accessibilityLabel="検索結果">
          {found.bots.length > 0 && (
            <View style={s.list}>
              {heading("Bot")}
              {found.bots.map((b) => (
                <BotRow key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onGo={go} />
              ))}
            </View>
          )}
          {found.sessions.length > 0 && (
            <View>
              {heading("チャット")}
              {sessionList(found.sessions)}
            </View>
          )}
          {content.hits.length > 0 && (
            <View style={s.list}>
              {heading("会話の中身")}
              {content.hits.map((h) => (
                <HitRow key={h.messageId} hit={h} onGo={go} />
              ))}
            </View>
          )}
          {content.loading && !content.hits.length && (
            <View style={[s.row, { paddingVertical: 0 }]}>
              <ActivityIndicator size={14} color={c.faint} />
              <Text style={[s.empty, { paddingHorizontal: 0, paddingVertical: 0 }]}>会話の中身を探しています</Text>
            </View>
          )}
          {content.error && <Text style={[s.empty, { paddingVertical: 0, color: c.stop }]}>{content.error}</Text>}
          {!found.bots.length && !found.sessions.length && !content.hits.length && !content.loading && !content.error && (
            <Text style={[s.empty, { paddingVertical: 0 }]}>見つかりませんでした</Text>
          )}
        </ScrollView>
      ) : group ? (
        <>
          <View style={s.backWrap}>
            <Pressable onPress={() => onGroup(undefined)} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.pressButton }]}>
              <ChevronLeft size={20} color={c.back} />
              <Text style={[s.rowText, { color: c.back }]}>戻る</Text>
              <StateMark bots={marked(bots.filter((b) => b.groupId !== group.id)).map((b) => ({ ...b, state: { ...b.state, running: false, waiting: 0 } }))} />
            </Pressable>
          </View>
          <ScrollView style={s.nav} contentContainerStyle={s.navBody} accessibilityLabel={group.name}>
            <View style={s.groupHead}>
              <Text numberOfLines={1} style={[s.groupTitle, { color: t.text }]}>
                {group.name}
              </Text>
              <Pressable onPress={() => setForm("edit-group")} style={({ pressed }) => [s.roundSmall, pressed && { backgroundColor: c.pressButton }]} accessibilityLabel="グループを編集">
                <Pencil size={16} color={c.muted} />
              </Pressable>
            </View>
            <View style={s.list}>
              {groupMembers(group, bots, main?.id).map((b) => (
                <BotRow key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onGo={go} />
              ))}
              <Pressable onPress={() => setForm("new-bot")} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.pressButton }]}>
                <SquarePlus size={20} color={c.muted} style={s.icon} />
                <Text style={[s.rowText, { color: c.muted }]}>Bot を追加</Text>
              </Pressable>
            </View>
          </ScrollView>
        </>
      ) : (
        <ScrollView style={s.nav} contentContainerStyle={s.navBody}>
          <Text numberOfLines={1} style={[s.title, { color: t.text }]}>
            karakuri
          </Text>
          <View style={s.list}>
            {main ? (
              <BotRow bot={main} star active={mainActive} onGo={go} />
            ) : (
              <Pressable onPress={() => go("/")} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.pressButton }]}>
                <Star size={20} color={c.muted} style={s.icon} />
                <Text style={[s.rowText, { color: c.muted }]}>メインの Bot を設定</Text>
              </Pressable>
            )}
            {leads.map(({ group: g, bot }) => (
              <BotRow key={bot.id} bot={bot} note={g.name} active={bot.id === botId} onGo={go} />
            ))}
          </View>
          {line}
          {heading("グループ")}
          <View style={s.list}>
            {groups.map((g) => (
              <Pressable key={g.id} onPress={() => onGroup(g.id)} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.pressButton }]}>
                <Folder size={20} color={t.text} style={s.icon} />
                <Text numberOfLines={1} style={[s.rowText, { color: t.text }]}>
                  {g.name}
                </Text>
                {/* メインと代表の Bot の印は、上の行に出ている */}
                <StateMark bots={marked(bots.filter((b) => b.groupId === g.id && !pinned.has(b.id)))} />
                <ChevronRight size={16} color={c.faint} />
              </Pressable>
            ))}
            <Pressable onPress={() => setForm("new-group")} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.pressButton }]}>
              <SquarePlus size={20} color={c.muted} style={s.icon} />
              <Text style={[s.rowText, { color: c.muted }]}>グループを作成</Text>
            </Pressable>
          </View>
          {pluginPages.length > 0 && (
            <>
              {line}
              {heading("拡張")}
              <View style={s.list}>
                {pluginPages.map((pg) => {
                  const to = `/p/${encodeURIComponent(pg.pluginId)}/${encodeURIComponent(pg.id)}`;
                  const active = path === to;
                  return (
                    <Pressable key={to} onPress={() => push(to)} accessibilityState={{ selected: active }} style={({ pressed }) => [s.row, bg(active, pressed)]}>
                      <Puzzle size={20} color={active ? t.text : c.item} style={s.icon} />
                      <Text numberOfLines={1} style={[s.rowText, { color: active ? t.text : c.item, fontWeight: active ? "500" : "400" }]}>
                        {pg.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}
          {line}
          <View style={s.chatHeading}>
            {heading("チャット")}
            <Pressable
              onPress={() => setShowNsfw(!showNsfw)}
              accessibilityRole="switch"
              accessibilityState={{ checked: showNsfw }}
              accessibilityLabel={showNsfw ? "NSFW のチャットを隠す" : "NSFW のチャットも表示する"}
              hitSlop={8}
              style={({ pressed }) => [s.nsfw, showNsfw ? { backgroundColor: c.nsfwOnBg } : pressed && { backgroundColor: c.pressButton }]}
            >
              {showNsfw ? <Eye size={14} color={c.nsfwOnText} /> : <EyeOff size={14} color={c.muted} />}
              <Text style={[s.nsfwText, { color: showNsfw ? c.nsfwOnText : c.muted }]}>NSFW</Text>
            </Pressable>
          </View>
          {sessionList(sessions)}
          {sessions.length === 0 && <Text style={s.empty}>まだチャットはありません</Text>}
        </ScrollView>
      )}
      {busy && (
        <View style={s.stopWrap}>
          <Pressable onPress={() => void stopAll()} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.pressButton }]}>
            <OctagonX size={16} color={c.stop} />
            <Text style={[s.rowText, { color: c.stop }]}>すべての Bot を止める</Text>
          </Pressable>
        </View>
      )}
      <View style={[s.bottom, { paddingBottom: Math.max(16, insets.bottom) }]}>
        <Pressable onPress={() => push("/settings")} style={({ pressed }) => [s.round, { backgroundColor: pressed ? c.roundPress : c.round }]} accessibilityLabel="設定">
          <Settings size={20} color={t.text} />
        </Pressable>
        <View style={[s.search, { backgroundColor: c.round }]}>
          <Search size={16} color={t.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="検索"
            placeholderTextColor={t.muted}
            accessibilityLabel="Bot・チャット・会話の中身を検索"
            returnKeyType="search"
            style={[s.searchInput, { color: t.text }]}
          />
        </View>
        <Pressable onPress={() => go("/new")} style={({ pressed }) => [s.round, { backgroundColor: pressed ? c.roundPress : c.round }]} accessibilityLabel="新しいチャット">
          <SquarePen size={20} color={t.text} />
        </Pressable>
      </View>
      {acting && <SessionPopover at={acting} active={acting.session.id === sessionId} onClose={() => setActing(null)} onRename={() => setEditing(acting.session.id)} />}
      {form === "new-group" && <GroupForm onClose={() => setForm(null)} onSaved={(g) => onGroup(g.id)} />}
      {form === "edit-group" && group && <GroupForm initial={group} onClose={() => setForm(null)} onDeleted={() => onGroup(undefined)} />}
      {/* 作ると、その Bot の会話に移る。移ったらメニューは閉じる */}
      {form === "new-bot" && group && <AgentForm kind="bot" groupId={group.id} onClose={() => setForm(null)} />}
    </View>
  );
}

/** 画面をずらす時間と速さ（Web の duration-300 ease-out） */
const DURATION = 300;
const EASE_OUT = Easing.bezier(0, 0, 0.2, 1);
/** 閉じているとき、左端からこの幅の中で右に払うと開く */
const EDGE = 24;
/** ずらした画面の角の丸み（rounded-l-[2.5rem]）と影（shadow-2xl） */
const RADIUS = 40;
const SHADOW = "0px 25px 50px -12px rgba(0, 0, 0, 0.25)";

export function MenuProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const c = useMenuColors();
  const path = usePathname();
  const { bots, groups, settings } = useApp();
  const { width: screen } = useWindowDimensions();
  // メニューの幅。w-[82vw] max-w-80
  const width = Math.min(screen * 0.82, 320);
  const x = useRef(new Animated.Value(0)).current;
  // 開いているか。shown は、閉じる動きが終わるまでメニューを見せておくため
  const [visible, setVisible] = useState(false);
  const [shown, setShown] = useState(false);
  const live = useRef({ open: false, width, start: 0 });
  live.current.width = width;
  // 開いているグループ。最初に開いたときだけ今の Bot に合わせ、その後はユーザーが選んだときだけ変える
  const [groupId, setGroupId] = useState<string>();
  const chosen = useRef(false);
  const where = useRef({ path, bots, groups, mainBotId: settings.mainBotId });
  where.current = { path, bots, groups, mainBotId: settings.mainBotId };

  const slide = useRef({
    open() {
      if (!chosen.current) {
        chosen.current = true;
        const w = where.current;
        setGroupId(initialGroupId(current(w.path).botId, w.groups, w.bots, w.mainBotId));
      }
      live.current.open = true;
      setShown(true);
      setVisible(true);
      Animated.timing(x, { toValue: live.current.width, duration: DURATION, easing: EASE_OUT, useNativeDriver: true }).start();
    },
    close() {
      Keyboard.dismiss();
      live.current.open = false;
      setVisible(false);
      Animated.timing(x, { toValue: 0, duration: DURATION, easing: EASE_OUT, useNativeDriver: true }).start(({ finished }) => {
        if (finished && !live.current.open) setShown(false);
      });
    },
  }).current;

  // 左端から右に払うと開き、開いているときに左に払うと閉じる
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) => {
          if (Math.abs(g.dx) < 10 || Math.abs(g.dx) < Math.abs(g.dy) * 1.5) return false;
          return live.current.open ? g.dx < 0 : g.x0 < EDGE && g.dx > 0;
        },
        onPanResponderGrant: () => {
          live.current.start = live.current.open ? live.current.width : 0;
          x.stopAnimation();
          setShown(true);
        },
        onPanResponderMove: (_, g) => x.setValue(Math.max(0, Math.min(live.current.width, live.current.start + g.dx))),
        onPanResponderRelease: (_, g) => {
          const at = live.current.start + g.dx;
          if (g.vx > 0.3 || (g.vx > -0.3 && at > live.current.width / 2)) slide.open();
          else slide.close();
        },
        onPanResponderTerminate: () => (live.current.open ? slide.open() : slide.close()),
        onPanResponderTerminationRequest: () => false,
      }),
    [x, slide],
  );

  // 画面が回って幅が変わったら合わせる
  useEffect(() => {
    if (live.current.open) x.setValue(width);
  }, [width, x]);
  // 別の画面に移ったら閉じる（Bot を作ったときなど）
  useEffect(() => {
    if (live.current.open) slide.close();
  }, [path, slide]);
  // 戻るボタンで閉じる
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      slide.close();
      return true;
    });
    return () => sub.remove();
  }, [visible, slide]);

  const value = useMemo(() => ({ open: slide.open, close: slide.close }), [slide]);
  const round = shown ? { borderTopLeftRadius: RADIUS, borderBottomLeftRadius: RADIUS } : null;
  return (
    <Ctx.Provider value={value}>
      <View style={[s.root, { backgroundColor: c.bg }]} {...pan.panHandlers}>
        <View
          style={[s.side, { width }, !shown && s.hidden]}
          pointerEvents={shown ? "auto" : "none"}
          importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
          accessibilityElementsHidden={!shown}
        >
          <Menu open={visible} close={slide.close} groupId={groupId} onGroup={setGroupId} />
        </View>
        <Animated.View style={[s.main, { backgroundColor: t.bg, transform: [{ translateX: x }] }, round, shown && { boxShadow: SHADOW }]}>
          <View style={[s.clip, round, shown && s.cut]}>
            {children}
            {visible && <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]} onPress={slide.close} accessibilityLabel="メニューを閉じる" />}
          </View>
        </Animated.View>
      </View>
    </Ctx.Provider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  side: { position: "absolute", top: 0, bottom: 0, left: 0 },
  hidden: { opacity: 0 },
  main: { flex: 1 },
  clip: { flex: 1 },
  cut: { overflow: "hidden" },
  panel: { flex: 1 },
  nav: { flex: 1 },
  navBody: { paddingHorizontal: 12, paddingBottom: 12 },
  found: { paddingHorizontal: 12, paddingVertical: 20, gap: 16 },
  list: { gap: 2 },
  // flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15px]
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12 },
  sessionRow: { paddingRight: 36, gap: 8 },
  rowText: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 22.5 },
  rowNote: { maxWidth: "40%", flexShrink: 0, fontSize: 12 },
  icon: { marginHorizontal: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: MARK.unread },
  moreWrap: { position: "absolute", top: 0, bottom: 0, right: 4, justifyContent: "center" },
  more: { padding: 4, borderRadius: 6 },
  edit: { borderRadius: 8, borderWidth: 2, paddingHorizontal: 8, paddingVertical: 4, fontSize: 14, lineHeight: 20 },
  pop: { position: "absolute", width: 144, borderRadius: 12, borderWidth: 1, paddingVertical: 4, overflow: "hidden", boxShadow: "0px 10px 15px -3px rgba(0, 0, 0, 0.1), 0px 4px 6px -4px rgba(0, 0, 0, 0.1)" },
  popItem: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6 },
  popText: { fontSize: 14, lineHeight: 20 },
  chatHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingRight: 4 },
  nsfw: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: -4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  nsfwText: { fontSize: 12, lineHeight: 16 },
  heading: { paddingHorizontal: 12, paddingBottom: 4, fontSize: 12, lineHeight: 16, fontWeight: "500", color: "#71717a" },
  title: { paddingHorizontal: 12, paddingTop: 24, paddingBottom: 20, fontSize: 24, lineHeight: 32, fontWeight: "700" },
  backWrap: { paddingHorizontal: 12, paddingTop: 16 },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12, paddingLeft: 12 },
  groupTitle: { flexShrink: 1, fontSize: 20, lineHeight: 28, fontWeight: "700" },
  roundSmall: { padding: 10, borderRadius: 999 },
  line: { height: 1, marginHorizontal: 12, marginVertical: 16 },
  empty: { paddingHorizontal: 12, paddingVertical: 4, fontSize: 14, lineHeight: 20, color: "#71717a" },
  stopWrap: { paddingHorizontal: 12, paddingBottom: 8 },
  bottom: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  search: { flex: 1, minWidth: 0, height: 44, borderRadius: 22, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  searchInput: { flex: 1, minWidth: 0, fontSize: 16, paddingVertical: 0 },
  // block rounded-xl px-3 py-2
  hit: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, gap: 2 },
  hitHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  hitMeta: { fontSize: 12, lineHeight: 16 },
  hitText: { fontSize: 13, lineHeight: 18 },
});
