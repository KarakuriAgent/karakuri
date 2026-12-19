// 会話の画面。Bot とチャットで共通。中身の状態は @karakuri/client/react のフックが持つ
import { ArrowDown, Clock, Hand, Menu, MoreHorizontal } from "lucide-react-native";
import { useMemo, useRef, useState, type ReactNode } from "react";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { accentOf, timeLabel, toolCallViews, withAttached, type AgentProfile, type ChatMessage, type Draft, type InboxItem, type ToolActivity, type ToolApproval, type ToolQuestion, type UserInput } from "@karakuri/client";
import { useApp, useClient, useSeen } from "@karakuri/client/react";
import { AppHostContext, AskContext, type AppHost } from "./host";
import { Avatar } from "../ui/Avatar";
import { Button, Dot, Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";
import { useMenu } from "../menu/SideMenu";
import { Modal, type IconType } from "../ui/kit";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import { DraftView, MessageView } from "./MessageView";
import { QuestionCard } from "./QuestionCard";
import { CallBar, CallButton, type CallProps } from "../voice/VoiceCall";

type Item =
  | { kind: "message"; message: ChatMessage; time?: string }
  | { kind: "draft"; draft: Draft }
  | { kind: "pending"; item: InboxItem }
  | { kind: "approval"; approval: ToolApproval }
  | { kind: "question"; question: ToolQuestion }
  /** ほかの Bot の確認待ち（メインの Bot） */
  | { kind: "waiting"; x: ToolApproval | ToolQuestion; bot: AgentProfile }
  | { kind: "error"; text: string }
  | { kind: "working" };

export interface ConversationProps {
  /** この会話の承認と質問か */
  owns(x: { sessionId: string; agentId: string }): boolean;
  agent: AgentProfile | undefined;
  title: string;
  messages: ChatMessage[];
  draft: Draft | null;
  tools: ToolActivity[];
  running: boolean;
  loading: boolean;
  error: string | null;
  clearError(): void;
  rejected: UserInput | null;
  pending?: InboxItem[];
  older?: { hasMore: boolean; loading: boolean; load(): void };
  /** ほかの会話の承認と質問も、ここで決められるようにする（メインの Bot） */
  showOthers?: boolean;
  onSend(input: UserInput): void;
  onAbort?(): void;
  onDraft?(text: string): void;
  composerExtra?: ReactNode;
  /** 会話の上に出すもの（中期記憶の整理中など） */
  notice?: string;
  /** 右上の「…」から開くもの（Web の Conversation の menu） */
  actions?: ConversationAction[];
  /** 「…」の一番上に出す説明（グループ・モデル・思考） */
  info?: string;
  /** 会話がまだないときに出すもの。なければ「何をお手伝いしましょう？」 */
  empty?: ReactNode;
  /** 入力欄を使えなくする（チャット用のエージェントがないとき） */
  disabled?: boolean;
  /** 入力欄の薄い字（「X にメッセージを送信」） */
  placeholder?: string;
  /** 会話の上に出す、押せる知らせ（裏の処理の進行中など） */
  status?: { label: string; onPress(): void };
  /** 名前とアイコンを押したとき（Bot の編集） */
  onAgent?(): void;
  /** 音声通話 */
  call?: CallProps;
  /** 変わるたびに入力欄にカーソルを置く */
  focusKey?: string;
  /** モデルが画像を読めるか */
  allowImages?: boolean;
  /** 実行中でも送れるか */
  sendWhileRunning?: boolean;
}

export type ConversationAction = { label: string; icon: IconType; onPress(): void; danger?: boolean };

function Actions({ items, info }: { items: ConversationAction[]; info?: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} style={s.menuButton} accessibilityLabel="会話のメニュー">
        <MoreHorizontal size={20} color={t.text} />
      </Pressable>
      <Modal open={open} onClose={() => setOpen(false)} title="メニュー">
        {info ? <Text style={{ fontSize: 12, lineHeight: 17, color: t.muted }}>{info}</Text> : null}
        {items.map((a) => (
          <Pressable
            key={a.label}
            onPress={() => {
              setOpen(false);
              a.onPress();
            }}
            style={({ pressed }) => [s.action, pressed && { backgroundColor: t.hover }]}
          >
            <a.icon size={18} color={a.danger ? t.danger : t.label} />
            <Text style={{ fontSize: 15, color: a.danger ? t.danger : t.text }}>{a.label}</Text>
          </Pressable>
        ))}
      </Modal>
    </>
  );
}

export function Conversation(p: ConversationProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const menu = useMenu();
  const { api } = useClient();
  const { approvals, questions, bots, toolProviders, report } = useApp();
  const promptProviders = toolProviders.filter((x) => x.enabled && x.prompts && p.agent?.tools.some((b) => b.providerId === x.id));
  const [insertion, setInsertion] = useState<{ text: string }>();
  const [attached, setAttached] = useState<{ id: string; name: string; text: string }[]>([]);
  const [askingId, setAskingId] = useState<string>();
  const [unsent, setUnsent] = useState<UserInput | null>(null);
  const detach = (id: string) => setAttached((cur) => (cur.some((a) => a.id === id) ? cur.filter((a) => a.id !== id) : cur));
  const host = useMemo<AppHost>(
    () => ({
      insert: (text) => setInsertion({ text }),
      attach: (id, name, text) => (text ? setAttached((cur) => [...cur.filter((a) => a.id !== id), { id, name, text }]) : setAttached((cur) => cur.filter((a) => a.id !== id))),
    }),
    [],
  );
  const accent = accentOf(p.agent);

  const mine = approvals.filter(p.owns);
  const asked = questions.filter(p.owns);
  // ほかの Bot が待っている承認と質問（古い順）。チャットの分は、そのチャットにだけ出す
  const others = p.showOthers
    ? [...approvals, ...questions].filter((x) => !p.owns(x) && bots.some((b) => b.id === x.agentId)).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    : [];
  useSeen([...mine, ...asked, ...others]);
  const elsewhere = approvals.length + questions.length > mine.length + asked.length + others.length;

  // 先にほかで決まったら、印も消える
  const asking = mine.find((a) => a.id === askingId);
  const together = asking ? approvals.filter((a) => a.runId === asking.runId).length : 0;
  const sendQuestion = async (input: UserInput) => {
    setAskingId(undefined);
    try {
      await api.askApproval(asking!.id, input.text);
    } catch (e) {
      report(e);
      setUnsent(input);
    }
  };

  const calls = useMemo(() => toolCallViews(p.messages, p.tools, p.running, approvals, questions), [p.messages, p.tools, p.running, approvals, questions]);

  // 道具のカードに出ていない承認と質問（実行の外で待っているもの）
  const shown = new Set([...calls.values()].flat().flatMap((c) => [c.pending?.id, c.question?.id]));
  const loose: Item[] = [
    ...mine.filter((a) => !shown.has(a.id)).map((approval): Item => ({ kind: "approval", approval })),
    ...asked.filter((q) => !shown.has(q.id)).map((question): Item => ({ kind: "question", question })),
    ...others.map((x): Item => ({ kind: "waiting", x, bot: bots.find((b) => b.id === x.agentId)! })),
  ];

  const items: Item[] = [
    ...p.messages.map((message, i): Item => ({ kind: "message", message, time: timeLabel(message, p.messages[i - 1]) })),
    ...(p.pending ?? []).map((item): Item => ({ kind: "pending", item })),
    ...(p.draft ? [{ kind: "draft" as const, draft: p.draft }] : p.running ? [{ kind: "working" as const }] : []),
    ...loose,
    ...(p.error ? [{ kind: "error" as const, text: p.error }] : []),
  ];
  // 下から積む（新しいものが下）
  const data = items.slice().reverse();

  const key = (item: Item, i: number) =>
    item.kind === "message"
      ? item.message.id
      : item.kind === "approval"
        ? item.approval.id
        : item.kind === "question"
          ? item.question.id
          : item.kind === "waiting"
            ? item.x.id
            : item.kind === "pending"
              ? item.item.id
              : `${item.kind}-${i}`;

  // 入力欄の上の知らせ。押すと、待っているカードまで動かす
  const next = mine[0] ?? asked[0];
  const other = others[0] && bots.find((b) => b.id === others[0]!.agentId);
  const banner = next
    ? mine.length
      ? `承認待ちです${mine.length > 1 ? `（${mine.length} 件）` : ""}。許可か拒否を選ぶか、質問してください`
      : `「${asked[0]!.from}」が返事を待っています${asked.length > 1 ? `（ほか ${asked.length - 1} 件）` : ""}`
    : other
      ? `「${other.name}」が確認を待っています${others.length > 1 ? `（ほか ${others.length - 1} 件）` : ""}`
      : undefined;
  // 道具のカードの中にあるものは、その発言まで
  const target = next ? ([...calls].find(([, cs]) => cs.some((c) => c.pending?.id === next.id || c.question?.id === next.id))?.[0] ?? next.id) : others[0]?.id;
  const list = useRef<FlatList<Item>>(null);
  const retried = useRef(false);
  const [away, setAway] = useState(false);
  const scrollToTarget = () => {
    const index = data.findIndex((x, i) => key(x, i) === target);
    if (index < 0) return;
    retried.current = false;
    list.current?.scrollToIndex({ index, viewPosition: 0.5 });
  };

  const render = ({ item }: { item: Item }) => {
    switch (item.kind) {
      case "message":
        return (
          <View style={{ gap: 14 }}>
            {item.time ? <Text style={[s.time, { color: t.muted }]}>{item.time}</Text> : null}
            <MessageView message={item.message} calls={calls.get(item.message.id)} accent={accent} />
          </View>
        );
      case "draft":
        return <DraftView draft={item.draft} voice={!!p.call?.here || Boolean(p.messages.findLast((m) => m.role === "user")?.meta.voice)} />;
      case "working":
        return <ActivityIndicator style={{ alignSelf: "flex-start" }} />;
      case "pending":
        return (
          <View style={{ alignItems: "flex-end", gap: 4 }}>
            <View style={[s.pending, { backgroundColor: accent }]}>
              {item.item.author.type !== "user" ? <Text style={{ fontSize: 12, color: "#fff", opacity: 0.8 }}>{item.item.author.name} から</Text> : null}
              <Text numberOfLines={6} style={{ fontSize: 15, lineHeight: 24, color: "#fff" }}>
                {item.item.text}
              </Text>
            </View>
            <View style={s.queued}>
              <Clock size={12} color={t.muted} />
              <Muted>{item.item.status === "running" ? "準備中" : "待ち"}</Muted>
            </View>
          </View>
        );
      case "approval":
        return <ApprovalCard approval={item.approval} />;
      case "question":
        return item.question.background ? (
          <View style={{ gap: 6 }}>
            <Muted>「{item.question.from}」で続いている処理からの質問</Muted>
            <QuestionCard question={item.question} />
          </View>
        ) : (
          <QuestionCard question={item.question} />
        );
      case "waiting":
        // 質問すると答えはその Bot の会話に返るので、ここでは出さない
        return (
          <AskContext.Provider value={undefined}>
            <View style={{ gap: 8 }} accessibilityLabel={`${item.bot.name} の確認待ち`}>
              <View style={s.waitingHead}>
                <Avatar agent={item.bot} size={20} />
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, color: t.label }}>
                  <Text style={{ fontWeight: "600" }}>{item.bot.name}</Text> が{"args" in item.x ? "承認" : "答え"}を待っています
                </Text>
                <Text onPress={() => router.push(`/b/${encodeURIComponent(item.bot.id)}` as never)} style={{ paddingLeft: 8, fontSize: 12, color: t.link }}>
                  会話を開く
                </Text>
              </View>
              {"args" in item.x ? (
                <ApprovalCard approval={item.x} />
              ) : (
                <View style={{ gap: 6 }}>
                  <Muted>「{item.x.from}」からの質問</Muted>
                  <QuestionCard question={item.x} />
                </View>
              )}
            </View>
          </AskContext.Provider>
        );
      case "error":
        return (
          <Pressable onPress={p.clearError} style={[s.error, { borderColor: t.danger }]}>
            <Text style={{ color: t.danger }}>{item.text}</Text>
            <Muted>押すと閉じます</Muted>
          </Pressable>
        );
    }
  };


  return (
    <AppHostContext.Provider value={host}>
    <AskContext.Provider value={(a) => setAskingId(a.id)}>
    <KeyboardAvoidingView style={[s.root, { backgroundColor: t.bg }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={[s.header, { paddingTop: insets.top + 6, borderColor: t.border }]}>
        <Pressable onPress={menu.open} style={s.menuButton} accessibilityLabel="メニューを開く">
          <Menu size={22} color={t.text} />
          {elsewhere ? (
            <View style={s.badge}>
              <Dot color={t.warn} />
            </View>
          ) : bots.some((b) => b.state.unread) ? (
            <View style={s.badge}>
              <Dot color={t.unread} />
            </View>
          ) : null}
        </Pressable>
        <Pressable onPress={p.onAgent} disabled={!p.onAgent} style={s.agent}>
          {p.agent && <Avatar agent={p.agent} size={30} />}
          <Text numberOfLines={1} style={[s.title, { color: t.text }]}>
            {p.title}
          </Text>
        </Pressable>
        {p.running ? <ActivityIndicator size="small" /> : null}
        {p.call ? <CallButton call={p.call} /> : null}
        {p.actions?.length ? <Actions items={p.actions} info={p.info} /> : null}
      </View>
      {p.call ? <CallBar call={p.call} /> : null}
      {p.notice ? <Muted style={s.notice}>{p.notice}</Muted> : null}
      {p.status ? (
        <Pressable onPress={p.status.onPress} style={[s.status, { backgroundColor: t.tones.blue.bg }]}>
          <Text style={{ fontSize: 13, color: t.tones.blue.fg }}>{p.status.label}</Text>
        </Pressable>
      ) : null}
      {p.loading ? (
        <ActivityIndicator style={{ flex: 1 }} />
      ) : (
        <View style={{ flex: 1 }}>
          <FlatList
            ref={list}
            inverted
            data={data}
            keyExtractor={key}
            renderItem={render}
            contentContainerStyle={[s.list, !data.length && { flexGrow: 1 }]}
            keyboardShouldPersistTaps="handled"
            onEndReached={() => p.older?.hasMore && !p.older.loading && p.older.load()}
            onEndReachedThreshold={0.3}
            // 逆さの一覧なので、0 が一番下
            onScroll={(e) => setAway(e.nativeEvent.contentOffset.y > 300)}
            scrollEventThrottle={100}
            onScrollToIndexFailed={(info) => {
              // まだ測っていない行。おおよその位置まで動かしてから、もう一度だけ
              list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              if (retried.current) return;
              retried.current = true;
              setTimeout(() => list.current?.scrollToIndex({ index: info.index, viewPosition: 0.5 }), 100);
            }}
            ListFooterComponent={p.older?.loading ? <ActivityIndicator /> : p.older?.hasMore ? <Button small variant="ghost" title="前のやりとりを読む" onPress={p.older.load} /> : undefined}
            ListEmptyComponent={<View style={s.empty}>{p.empty ?? <Text style={[s.welcome, { color: t.text }]}>何をお手伝いしましょう？</Text>}</View>}
          />
          {away && data.length ? (
            <Pressable
              onPress={() => list.current?.scrollToOffset({ offset: 0 })}
              style={[s.jump, { backgroundColor: t.sheet, borderColor: t.border }]}
              accessibilityLabel="最新へ"
            >
              <ArrowDown size={16} color={t.text} />
            </Pressable>
          ) : null}
        </View>
      )}
      <View style={{ paddingBottom: insets.bottom }}>
        {banner ? (
          <Pressable onPress={scrollToTarget} style={[s.banner, { backgroundColor: t.tones.amber.bg }]}>
            <Hand size={16} color={t.tones.amber.fg} />
            <Text style={{ flex: 1, fontSize: 13, color: t.tones.amber.fg }}>{banner}</Text>
          </Pressable>
        ) : null}
        <Composer
          placeholder={p.placeholder}
          disabled={p.disabled}
          running={p.running}
          restore={unsent ?? p.rejected}
          onSend={(input) => {
            if (asking) return void sendQuestion(input);
            setUnsent(null);
            p.onSend({ ...input, text: withAttached(input.text, attached, (n) => Crypto.getRandomBytes(n)) });
            setAttached([]);
          }}
          onAbort={p.onAbort}
          onDraft={p.onDraft}
          extra={asking ? undefined : p.composerExtra}
          focusKey={p.focusKey}
          allowImages={p.allowImages}
          sendWhileRunning={p.sendWhileRunning}
          promptProviders={promptProviders}
          insertion={insertion}
          attached={attached.map((a) => ({ ...a, remove: () => detach(a.id) }))}
          {...(asking && { question: { text: `この操作について質問します。${together > 1 ? `承認待ちの ${together} 件は` : ""}実行せずに、Bot が答えます`, onCancel: () => setAskingId(undefined) } })}
        />
      </View>
    </KeyboardAvoidingView>
    </AskContext.Provider>
    </AppHostContext.Provider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  menuButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: 4, right: 2 },
  agent: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  title: { flexShrink: 1, fontSize: 17, fontWeight: "600" },
  action: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 },
  status: { paddingVertical: 6, paddingHorizontal: 14, alignItems: "center" },
  notice: { textAlign: "center", paddingVertical: 4 },
  list: { padding: 14, gap: 14 },
  pending: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8, maxWidth: "85%", opacity: 0.6 },
  queued: { flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 8 },
  time: { textAlign: "center", fontSize: 12, paddingVertical: 4 },
  waitingHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  jump: { position: "absolute", bottom: 12, alignSelf: "center", padding: 8, borderRadius: 999, borderWidth: 1, elevation: 3 },
  banner: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 12, marginBottom: 6, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  welcome: { fontSize: 22, fontWeight: "600", textAlign: "center" },
  error: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 2 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, transform: [{ scaleY: -1 }] },
});
