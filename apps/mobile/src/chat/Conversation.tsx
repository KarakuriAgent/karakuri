// 会話の画面。Bot とチャットで共通。中身の状態は @karakuri/client/react のフックが持つ
// 見た目は Web の chat/Conversation.tsx（浮かせた丸いボタン、中央のアイコン、薄れて消える上端、浮いた入力欄）
import { AlertTriangle, ArrowDown, Clock, Hand, Menu, MoreHorizontal, Phone, SquareTerminal, X } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { BlurTargetView } from "expo-blur";
import { ActivityIndicator, Animated, Easing, FlatList, Keyboard, Modal as RNModal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { accentOf, MESSAGE_PARAM, timeLabel, toolCallViews, withAttached, type AgentProfile, type ChatMessage, type Draft, type InboxItem, type ToolActivity, type ToolApproval, type ToolQuestion, type UserInput } from "@karakuri/client";
import { useApp, useClient, useSeen } from "@karakuri/client/react";
import { AppHostContext, AskContext, type AppHost } from "./host";
import { Avatar } from "../ui/Avatar";
import { useMenu } from "../menu/SideMenu";
import type { IconType } from "../ui/kit";
import { Composer } from "./Composer";
import { CompactingNote, CompactionDivider, DraftView, LiveVoiceTranscript, MessageView } from "./MessageView";
import { QuestionCard } from "./QuestionCard";
import { ToolCardView } from "./ToolCardView";
import { BlurTarget, Fade, Frost, Pulse, shadow, Spinner, useLook, useReduceMotion } from "./look";
import { CallControls, CallRing, type CallProps } from "../voice/VoiceCall";

type Item =
  | { kind: "message"; message: ChatMessage; time?: string }
  | { kind: "live"; text: string }
  | { kind: "draft"; draft: Draft | null }
  | { kind: "pending"; item: InboxItem }
  | { kind: "approval"; approval: ToolApproval }
  | { kind: "question"; question: ToolQuestion }
  /** ほかの Bot の確認待ち（メインの Bot） */
  | { kind: "waiting"; x: ToolApproval | ToolQuestion; bot: AgentProfile };

export interface ConversationProps {
  /** この会話の承認と質問か */
  owns(x: { sessionId: string; agentId: string }): boolean;
  agent: AgentProfile | undefined;
  title: string;
  messages: ChatMessage[];
  draft: Draft | null;
  tools: ToolActivity[];
  running: boolean;
  /** 会話が長くなったので、古い部分を要約している（チャットだけ） */
  compacting?: boolean;
  /** モデルに渡す会話の境目と、それより前を置き換えた要約（チャットだけ） */
  compaction?: { startMessageId: string; summary: string } | null;
  loading: boolean;
  error: string | null;
  clearError(): void;
  rejected: UserInput | null;
  pending?: InboxItem[];
  older?: { hasMore: boolean; loading: boolean; load(): void };
  /** 検索の結果から飛ぶとき、そのメッセージまで読み込む（Bot の会話）。無ければ false */
  reveal?(messageId: string): Promise<boolean>;
  /** ほかの会話の承認と質問も、ここで決められるようにする（メインの Bot） */
  showOthers?: boolean;
  onSend(input: UserInput): void;
  onAbort?(): void;
  onDraft?(text: string): void;
  /** 入力欄の直上に出すもの（モデルの切り替え。承認について質問している間は出さない） */
  composerExtra?: ReactNode;
  /** 名前の下に一時的に出す説明（中期記憶の整理中など） */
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
  /** 名前の下に出し、押すと詳しく見られるもの（裏の処理の進行中など） */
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

/** size-10 rounded-full bg-zinc-200/80 backdrop-blur */
function Round({ onPress, label, children }: { onPress(): void; label: string; children: ReactNode }) {
  const l = useLook();
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} style={({ pressed }) => [s.round, pressed && { opacity: 0.7 }]}>
      <Frost color={l.round} radius={20} />
      {children}
    </Pressable>
  );
}

/** 右上の「…」。押すと、ボタンの下に小さなメニューを出す */
function Actions({ items, info, top }: { items: ConversationAction[]; info?: string; top: number }) {
  const l = useLook();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Round onPress={() => setOpen((o) => !o)} label="会話のメニュー">
        <MoreHorizontal size={20} color={l.text} />
      </Round>
      <RNModal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent navigationBarTranslucent>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
        <View style={[s.dropdown, { top, backgroundColor: l.sheet, borderColor: l.sheetBorder, boxShadow: shadow.xl }]}>
          {info ? <Text style={[s.info, { color: l.muted }]}>{info}</Text> : null}
          {items.map((a) => (
            <Pressable
              key={a.label}
              onPress={() => {
                setOpen(false);
                a.onPress();
              }}
              style={({ pressed }) => [s.action, pressed && { backgroundColor: l.hover }]}
            >
              <a.icon size={16} color={a.danger ? l.red : l.text} />
              <Text style={{ fontSize: 14, color: a.danger ? l.red : l.text }}>{a.label}</Text>
            </Pressable>
          ))}
        </View>
      </RNModal>
    </>
  );
}

/** キーボードが出ているか。出ている間は、下の余白を画面の端の分だけ詰める（Web の focus-within:pb-4） */
function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const subs = [Keyboard.addListener("keyboardDidShow", () => setShown(true)), Keyboard.addListener("keyboardDidHide", () => setShown(false))];
    return () => subs.forEach((x) => x.remove());
  }, []);
  return shown;
}

export function Conversation(p: ConversationProps) {
  const l = useLook();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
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
  const call = p.call;
  const inCall = !!call?.here;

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
  const toolRunning = [...calls.values()].some((cs) => cs.some((c) => c.status === "running"));

  // 道具のカードに出ていない承認と質問（実行の外で待っているもの）
  const shown = new Set([...calls.values()].flat().flatMap((c) => [c.pending?.id, c.question?.id]));
  const loose: Item[] = [
    ...mine.filter((a) => !shown.has(a.id)).map((approval): Item => ({ kind: "approval", approval })),
    ...asked.filter((q) => !shown.has(q.id)).map((question): Item => ({ kind: "question", question })),
    ...others.map((x): Item => ({ kind: "waiting", x, bot: bots.find((b) => b.id === x.agentId)! })),
  ];

  const items: Item[] = [
    ...p.messages.flatMap((message, i): Item[] => (message.meta.silent ? [] : [{ kind: "message", message, time: timeLabel(message, p.messages[i - 1]) }])),
    ...(call?.transcript.trim() ? [{ kind: "live" as const, text: call.transcript }] : []),
    ...(p.pending ?? []).map((item): Item => ({ kind: "pending", item })),
    ...(p.draft || p.running ? [{ kind: "draft" as const, draft: p.draft }] : []),
    ...loose,
  ];
  // 下から積む（新しいものが下）
  const data = items.slice().reverse();
  const isEmpty = !p.loading && !items.length && !inCall;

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
  // 検索の結果から開いたとき（?m=）、その発言の位置まで飛ぶ。読み込んでいなければ、先に読み込む
  const params = useLocalSearchParams<Record<typeof MESSAGE_PARAM, string>>();
  const focusId = typeof params[MESSAGE_PARAM] === "string" ? params[MESSAGE_PARAM] : undefined;
  const clearFocus = () => router.setParams({ [MESSAGE_PARAM]: undefined });
  const [marked, setMarked] = useState<string>();
  const revealing = useRef<string>(undefined);
  useEffect(() => {
    const id = focusId;
    if (!id || p.loading) return;
    if (!p.messages.some((m) => m.id === id)) {
      if (!p.reveal || revealing.current === id) return; // チャットは全部を読み込むので、届くのを待つ
      revealing.current = id;
      void p.reveal(id).then((ok) => !ok && clearFocus());
      return;
    }
    const index = data.findIndex((x) => x.kind === "message" && x.message.id === id);
    if (index < 0) return;
    const t = setTimeout(() => {
      retried.current = false;
      list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
      setMarked(id);
      revealing.current = undefined;
      clearFocus();
    }, 50);
    return () => clearTimeout(t);
  }, [focusId, p.loading, p.messages]);
  useEffect(() => {
    if (!marked) return;
    const t = setTimeout(() => setMarked(undefined), 2500);
    return () => clearTimeout(t);
  }, [marked]);

  const scrollToTarget = () => {
    const index = data.findIndex((x, i) => key(x, i) === target);
    if (index < 0) return;
    retried.current = false;
    list.current?.scrollToIndex({ index, viewPosition: 0.5 });
  };

  // 上の帯の高さ（Web の h-32、通話中は h-60）。会話はこの下に潜って薄れる
  const top = insets.top + 12;
  const headerHeight = insets.top + (inCall ? 240 : 128);
  const fadeTo = inCall ? 0.9 : 0.7;
  const solidUntil = insets.top / headerHeight;
  // 通話の始めと終わりに、帯とアイコンを 300ms かけて伸び縮みさせる（Web の transition-all duration-300）
  const reduce = useReduceMotion();
  const grow = useRef(new Animated.Value(inCall ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) return grow.setValue(inCall ? 1 : 0);
    const a = Animated.timing(grow, { toValue: inCall ? 1 : 0, duration: 300, easing: Easing.bezier(0.4, 0, 0.2, 1), useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [inCall, reduce, grow]);
  const animatedHeight = grow.interpolate({ inputRange: [0, 1], outputRange: [insets.top + 128, insets.top + 240] });
  const avatarSize = grow.interpolate({ inputRange: [0, 1], outputRange: [56, 80] });
  // アイコンは終わりの大きさで描いて縮める（文字の大きさも一緒に変わる）
  const avatarScale = grow.interpolate({ inputRange: [0, 1], outputRange: inCall ? [0.7, 1] : [1, 80 / 56] });
  const blurTarget = useRef<ComponentRef<typeof View>>(null);

  /** 道具の外で届いた質問。枠は amber（Web の WaitingBots と同じ） */
  const questionBox = (q: ToolQuestion, note: string) => (
    <View style={[s.questionBox, { borderColor: l.amberBorder }]}>
      <Text style={{ marginBottom: 8, fontSize: 12, lineHeight: 16, color: l.muted }}>{note}</Text>
      <QuestionCard question={q} />
    </View>
  );

  const render = ({ item }: { item: Item }) => {
    switch (item.kind) {
      case "message":
        return (
          <View style={[{ gap: 16 }, marked === item.message.id && { backgroundColor: l.amberBox, borderRadius: 16, marginHorizontal: -8, paddingHorizontal: 8 }]}>
            {p.compaction?.startMessageId === item.message.id ? <CompactionDivider summary={p.compaction.summary} /> : null}
            {item.time ? <Text style={[s.time, { color: l.muted }]}>{item.time}</Text> : null}
            <MessageView message={item.message} calls={calls.get(item.message.id)} accent={accent} />
          </View>
        );
      case "live":
        return <LiveVoiceTranscript text={item.text} accent={accent} />;
      case "draft":
        return (
          <View>
            {p.running && p.compacting ? <CompactingNote /> : null}
            <DraftView draft={item.draft} toolRunning={toolRunning} voice={inCall || Boolean(p.messages.findLast((m) => m.role === "user")?.meta.voice)} />
          </View>
        );
      case "pending":
        return (
          <View style={{ alignItems: "flex-end", gap: 4 }}>
            <View style={[s.pending, { backgroundColor: accent }]}>
              {item.item.author.type !== "user" ? <Text style={{ fontSize: 12, color: "#fff", opacity: 0.8 }}>{item.item.author.name} から</Text> : null}
              <Text numberOfLines={6} style={{ fontSize: 15, lineHeight: 28, color: "#fff" }}>
                {item.item.text}
              </Text>
            </View>
            <View style={s.queued}>
              <Clock size={12} color={l.muted} />
              <Text style={{ fontSize: 12, color: l.muted }}>{item.item.status === "running" ? "準備中" : "待ち"}</Text>
            </View>
          </View>
        );
      case "approval":
        return <ToolCardView call={{ callId: item.approval.callId, name: item.approval.tool, args: item.approval.args, status: "running", pending: item.approval }} />;
      case "question":
        return questionBox(item.question, item.question.background ? `「${item.question.from}」で続いている処理からの質問` : `「${item.question.from}」からの質問`);
      case "waiting":
        // 質問すると答えはその Bot の会話に返るので、ここでは出さない
        return (
          <AskContext.Provider value={undefined}>
            <View accessibilityLabel={`${item.bot.name} の確認待ち`}>
              <View style={s.waitingHead}>
                <Avatar agent={item.bot} size={20} />
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, color: l.sub }}>
                  <Text style={{ fontWeight: "500" }}>{"args" in item.x && item.x.source ? `${item.bot.name}（${item.x.source.name}）` : item.bot.name}</Text> が{"args" in item.x ? "承認" : "答え"}を待っています
                </Text>
                <Text onPress={() => router.push(`/b/${encodeURIComponent(item.bot.id)}` as never)} style={{ paddingLeft: 8, fontSize: 12, color: l.link }}>
                  会話を開く
                </Text>
              </View>
              {"args" in item.x ? (
                <ToolCardView call={{ callId: item.x.callId, name: item.x.tool, args: item.x.args, status: "running", pending: item.x }} />
              ) : (
                <View style={{ marginTop: 8 }}>{questionBox(item.x, `「${item.x.from}」からの質問`)}</View>
              )}
            </View>
          </AskContext.Provider>
        );
    }
  };

  // bg-linear-to-b from-white via-white/70 to-transparent。ぼかす元に入れるので、丸いボタンの後ろでも同じ色になる
  const fade = (
    <Animated.View pointerEvents="none" style={[s.header, { height: animatedHeight }]}>
      <Fade
        color={l.bg}
        stops={[
          [0, 1],
          [solidUntil, 1],
          [solidUntil + (1 - solidUntil) / 2, fadeTo],
          [1, 0],
        ]}
      />
    </Animated.View>
  );

  const header = (
    <View pointerEvents="box-none" style={[s.header, { height: headerHeight }]}>
      <View style={[s.left, { top }]}>
        <Round onPress={menu.open} label="メニューを開く">
          <Menu size={20} color={l.text} />
        </Round>
        {elsewhere ? (
          <View style={[s.badge, { backgroundColor: "#f59e0b" }]} accessibilityLabel="ほかの会話に返事待ちあり" />
        ) : bots.some((b) => b.state.unread) ? (
          <View style={[s.badge, { backgroundColor: "#3b82f6" }]} accessibilityLabel="新着あり" />
        ) : null}
      </View>
      <View pointerEvents="box-none" style={[s.center, { top }]}>
        <Pressable onPress={p.onAgent} disabled={!p.onAgent} style={s.agent} accessibilityLabel={p.agent ? `${p.agent.name} の設定` : undefined}>
          {p.agent ? (
            <Animated.View style={[s.avatarWrap, { width: avatarSize, height: avatarSize }]}>
              {call && <CallRing call={call} accent={accent} />}
              <Animated.View style={{ transform: [{ scale: avatarScale }] }}>
                <Avatar agent={p.agent} size={inCall ? 80 : 56} working={p.running || (inCall && (call!.voice.phase === "thinking" || call!.voice.phase === "tool"))} />
              </Animated.View>
            </Animated.View>
          ) : null}
          <View style={[s.name, !p.agent && { marginTop: 8 }]}>
            <Frost color={l.pill} radius={999} />
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, fontWeight: "500", color: l.text }}>
              {p.agent?.name ?? p.title}
            </Text>
          </View>
        </Pressable>
        {inCall ? (
          <CallControls call={call!} />
        ) : p.notice ? (
          <Pulse style={{ marginTop: 4 }}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: l.muted }}>{p.notice}</Text>
          </Pulse>
        ) : null}
        {p.status && !inCall ? (
          <Pressable onPress={p.status.onPress} style={({ pressed }) => [s.status, pressed && { opacity: 0.7 }]}>
            <Frost color={l.pill} radius={999} />
            <SquareTerminal size={14} color={l.callText} />
            <Text style={{ fontSize: 12, lineHeight: 16, color: l.callText }}>{p.status.label}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={[s.right, { top }]}>
        {call?.available && !inCall ? (
          <Round onPress={call.start} label="音声通話を開始">
            <Phone size={18} color={l.text} />
          </Round>
        ) : null}
        {p.actions?.length ? <Actions items={p.actions} info={p.info} top={top + 48} /> : null}
      </View>
    </View>
  );

  const composer = (
    <Composer
      placeholder={p.placeholder}
      disabled={p.disabled}
      running={p.running}
      restore={unsent ?? p.rejected}
      onSend={(input) => {
        if (asking) {
          list.current?.scrollToOffset({ offset: 0 });
          return void sendQuestion(input);
        }
        setUnsent(null);
        list.current?.scrollToOffset({ offset: 0 });
        p.onSend({ ...input, text: withAttached(input.text, attached, (n) => Crypto.getRandomBytes(n)) });
        setAttached([]);
      }}
      onAbort={p.onAbort}
      onDraft={p.onDraft}
      focusKey={p.focusKey}
      allowImages={p.allowImages}
      sendWhileRunning={p.sendWhileRunning}
      promptProviders={promptProviders}
      insertion={insertion}
      attached={attached.map((a) => ({ ...a, remove: () => detach(a.id) }))}
      {...(asking && { question: { text: `この操作について質問します。${together > 1 ? `承認待ちの ${together} 件は` : ""}実行せずに、Bot が答えます`, onCancel: () => setAskingId(undefined) } })}
    />
  );

  const errorBanner = p.error ? (
    <View style={[s.banner, { backgroundColor: l.redBox }]}>
      <AlertTriangle size={16} color={l.redText} style={{ marginTop: 2 }} />
      <Text selectable style={{ flex: 1, fontSize: 14, lineHeight: 20, color: l.redText }}>
        {p.error}
      </Text>
      <Pressable onPress={p.clearError} accessibilityLabel="閉じる" hitSlop={8}>
        <X size={16} color={l.redText} />
      </Pressable>
    </View>
  ) : null;
  const modelControl = !asking && p.composerExtra ? <View style={s.model}>{p.composerExtra}</View> : null;

  return (
    <AppHostContext.Provider value={host}>
    <AskContext.Provider value={(a) => setAskingId(a.id)}>
    <View style={[s.root, { backgroundColor: l.bg }]}>
      <View style={{ flex: 1 }}>
        {/* 見出しの下に潜る中身。丸いボタンや名前の札が、ここをぼかして後ろに敷く */}
        <BlurTargetView ref={blurTarget} style={StyleSheet.absoluteFill}>
        {p.loading ? (
          <ActivityIndicator style={{ flex: 1 }} />
        ) : isEmpty ? (
          // 会話がまだないときは、入力欄も真ん中に出す
          <Animated.View style={[s.empty, { paddingTop: animatedHeight }]}>
            {p.empty ?? <Text style={[s.welcome, { color: l.text }]}>何をお手伝いしましょう？</Text>}
            <View style={{ alignSelf: "stretch", marginTop: 16 }}>
              {errorBanner}
              {modelControl}
              {composer}
            </View>
          </Animated.View>
        ) : (
          <FlatList
            ref={list}
            inverted
            data={data}
            keyExtractor={key}
            renderItem={render}
            extraData={marked}
            contentContainerStyle={[s.list, { paddingTop: 32 }]}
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
            ListFooterComponent={
              <>
                {/* 上の余白（見出しの下に潜る分）。通話の始めと終わりに伸び縮みする */}
                <Animated.View style={{ height: animatedHeight }} />
                {p.older?.hasMore ? (
                  <Pressable onPress={p.older.load} disabled={p.older.loading} style={({ pressed }) => [s.older, pressed && { backgroundColor: l.hover }]}>
                    {p.older.loading ? <Spinner size={14} color={l.muted} /> : null}
                    <Text style={{ fontSize: 12, color: l.muted }}>前のメッセージを読み込む</Text>
                  </Pressable>
                ) : null}
              </>
            }
          />
        )}
        {fade}
        </BlurTargetView>
        <BlurTarget.Provider value={blurTarget}>{header}</BlurTarget.Provider>
        {away && !isEmpty ? (
          <Pressable
            onPress={() => list.current?.scrollToOffset({ offset: 0 })}
            style={[s.jump, { backgroundColor: l.sheet, borderColor: l.sheetBorder, boxShadow: shadow.md }]}
            accessibilityLabel="最新へ"
          >
            <ArrowDown size={16} color={l.text} />
          </Pressable>
        ) : null}
      </View>
      {!isEmpty && !p.loading ? (
        <View style={[s.bottom, { paddingBottom: keyboard ? 16 : Math.max(16, insets.bottom) }]}>
          {errorBanner}
          {banner ? (
            <Pressable onPress={scrollToTarget} style={[s.banner, { backgroundColor: l.amberBanner }]}>
              <Hand size={16} color={l.amberText} style={{ marginTop: 2 }} />
              <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, color: l.amberText }}>{banner}</Text>
            </Pressable>
          ) : null}
          {modelControl}
          {composer}
        </View>
      ) : null}
    </View>
    </AskContext.Provider>
    </AppHostContext.Provider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  // absolute inset-x-0 top-0 px-3 pt-3
  header: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 },
  round: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  left: { position: "absolute", left: 12 },
  right: { position: "absolute", right: 12, flexDirection: "row", alignItems: "center", gap: 8 },
  badge: { position: "absolute", top: 0, right: 0, width: 10, height: 10, borderRadius: 5 },
  // absolute top-3 left-1/2 max-w-[70%] -translate-x-1/2 flex-col items-center
  center: { position: "absolute", left: "15%", right: "15%", alignItems: "center" },
  agent: { alignItems: "center", maxWidth: "100%" },
  avatarWrap: { alignItems: "center", justifyContent: "center", overflow: "visible" },
  // relative -mt-1.5 rounded-full px-3 py-0.5 text-[13px] font-medium
  name: { marginTop: -6, maxWidth: "100%", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 2 },
  // rounded-full px-3 py-1 text-xs gap-1.5
  status: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  // absolute top-12 right-0 w-60 rounded-2xl border py-1.5 shadow-xl
  dropdown: { position: "absolute", right: 12, width: 240, overflow: "hidden", borderRadius: 16, borderWidth: 1, paddingVertical: 6 },
  info: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, fontSize: 12, lineHeight: 16 },
  action: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  // space-y-4 px-4
  list: { paddingHorizontal: 16, gap: 16 },
  older: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "center", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  time: { textAlign: "center", fontSize: 12, lineHeight: 16, paddingVertical: 8 },
  pending: { borderRadius: 24, paddingHorizontal: 16, paddingVertical: 8, maxWidth: "85%", opacity: 0.6 },
  queued: { flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 8 },
  waitingHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  // w-fit max-w-full rounded-xl border p-3 text-[13px]
  questionBox: { alignSelf: "flex-start", maxWidth: "100%", borderWidth: 1, borderRadius: 12, padding: 12 },
  // absolute -top-12 left-1/2 rounded-full border p-2 shadow-md
  jump: { position: "absolute", bottom: 14, alignSelf: "center", padding: 8, borderRadius: 999, borderWidth: 1 },
  // px-3 pb-[max(1rem,env(safe-area-inset-bottom))]
  bottom: { paddingHorizontal: 12 },
  // mb-2 rounded-xl px-3 py-2 text-sm gap-2
  banner: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginBottom: 8, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  model: { flexDirection: "row", alignItems: "center", marginBottom: 6 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16, paddingBottom: 96 },
  welcome: { fontSize: 22, fontWeight: "600", textAlign: "center" },
});
