// Bot の会話。送信はすぐ終わり、進み具合は全体のイベントで受け取る
import { useEffect, useMemo, useRef, useState } from "react";
import { router } from "expo-router";
import { Brain, CalendarClock, Eye, FolderOpen, FolderSync, Pencil, RotateCcw, SquareTerminal } from "lucide-react-native";
import { ledGroup, resolveEffectiveModel, workDirOf, thinkingLabel, type ModelOverride } from "@karakuri/client";
import { useApp, useBotChat, useClient, useVisible } from "@karakuri/client/react";
import { Conversation } from "../chat/Conversation";
import { useCall } from "../voice/VoiceCall";
import { ModelPicker } from "../chat/ModelPicker";
import type { ConversationAction } from "../chat/Conversation";
import { FilesPanel, WorkspaceContext } from "../bots/FilesPanel";
import { JobsPanel, useJobs } from "../bots/JobsPanel";
import { MemoryPanel } from "../bots/MemoryPanel";
import { canSchedule, SchedulesPanel } from "../bots/SchedulesPanel";
import { SubscriptionsPanel, WATCH_TOOL } from "../bots/SubscriptionsPanel";
import { AgentForm } from "../settings/AgentForm";
import { confirmAsk, Hint } from "../ui/kit";

export function BotScreen({ botId, focusKey }: { botId: string; focusKey?: string }) {
  const { api } = useClient();
  const { bots, models, groups, settings, toolProviders, fresh, report } = useApp();
  const bot = bots.find((b) => b.id === botId);
  const chat = useBotChat(botId);
  const visible = useVisible();
  /** 画面を開いている間だけの上書き。予定などの自律動作には効かない */
  const [override, setOverride] = useState<ModelOverride>();
  // Bot の編集で既定を変えたら、上書きも戻す
  const defaultKey = `${bot?.modelId}\0${bot?.thinkingLevel}`;
  const prevDefaultKey = useRef(defaultKey);
  useEffect(() => {
    if (prevDefaultKey.current === defaultKey) return;
    prevDefaultKey.current = defaultKey;
    setOverride(undefined);
  }, [defaultKey]);
  const effective = resolveEffectiveModel(bot, models, override);
  const model = effective.model;

  // 削除された Bot。写しの一覧には、新しい Bot がまだないことがある
  const lost = fresh && !bot;
  useEffect(() => {
    if (lost) router.replace("/");
  }, [lost]);

  const unread = !!bot?.state.unread && visible && !chat.loading;
  useEffect(() => {
    if (unread) api.readBot(botId).catch(() => {}); // 失敗しても、次に開いたときに既読になる
  }, [unread, botId, api]);

  const [panel, setPanel] = useState<"edit" | "memory" | "jobs" | "watch" | "schedules" | "files" | "shared" | null>(null);
  const jobs = useJobs(bot, visible);
  /** 作業フォルダで最初に開くファイル（道具のカードから） */
  const [file, setFile] = useState<string>();
  const led = bot && ledGroup(bot, groups, settings.mainBotId);
  const workDir = bot && workDirOf(bot, toolProviders);
  const workspace = useMemo(() => (workDir ? { workDir, open: (path: string) => (setFile(path), setPanel("files")) } : undefined), [workDir]);
  const runningJobs = jobs.list.filter((j) => j.status === "running").length;
  // 予定の道具を外しても、残った予定は見られるようにする
  const scheduling = !!bot && canSchedule(bot);
  const [leftover, setLeftover] = useState(false);
  useEffect(() => {
    if (!scheduling && panel === null) api.schedules(botId).then((x) => setLeftover(x.length > 0), () => {});
  }, [scheduling, botId, panel, api]);

  const reset = async () => {
    if (!bot) return;
    if (!(await confirmAsk(`「${bot.name}」との会話を最初からにしますか？\n履歴と「今やっていること」の記憶が消えます。元に戻せません。`, { ok: "リセット", destructive: true }))) return;
    await api.resetBot(botId).catch(report);
  };

  const actions: ConversationAction[] = bot
    ? [
        { label: "今やっていること", icon: Brain, onPress: () => setPanel("memory") },
        ...(scheduling || leftover ? [{ label: "予定", icon: CalendarClock, onPress: () => setPanel("schedules") }] : []),
        ...(workDir ? [{ label: "作業フォルダ", icon: FolderOpen, onPress: () => (setFile(undefined), setPanel("files")) }] : []),
        ...(led ? [{ label: "共有フォルダ", icon: FolderSync, onPress: () => setPanel("shared") }] : []),
        ...(jobs.list.length ? [{ label: "裏の処理", icon: SquareTerminal, onPress: () => setPanel("jobs") }] : []),
        ...(toolProviders.some((p) => p.tools.some((x) => x.name === WATCH_TOOL)) ? [{ label: "変更の見張り", icon: Eye, onPress: () => setPanel("watch") }] : []),
        { label: "Bot を編集", icon: Pencil, onPress: () => setPanel("edit") },
        { label: "会話をリセット", icon: RotateCcw, danger: true, onPress: () => void reset() },
      ]
    : [];

  const call = useCall(
    { kind: "bot", botId },
    { available: !!bot, override: override && !effective.missingModelId ? override : undefined, sent: chat.pending.map((i) => i.text.trim()) },
  );

  return (
    <WorkspaceContext.Provider value={workspace}>
    <Conversation
      call={call}
      focusKey={focusKey}
      sendWhileRunning
      allowImages={!model || model.input.includes("image")}
      actions={actions}
      info={bot && `${groups.find((g) => g.id === bot.groupId)?.name} · ${model?.name ?? bot.modelId} · 思考 ${thinkingLabel(model, effective.thinkingLevel)}${effective.isOverridden ? "（一時変更中）" : ""}`}
      empty={<Hint style={{ textAlign: "center", maxWidth: 360 }}>{bot?.description || "話しかけてみましょう"}</Hint>}
      placeholder={bot ? `${bot.name} にメッセージを送信` : undefined}
      onAgent={bot ? () => setPanel("edit") : undefined}
      status={runningJobs ? { label: `裏で ${runningJobs} 件の処理が進行中`, onPress: () => setPanel("jobs") } : undefined}
      owns={(x) => x.agentId === botId}
      agent={bot}
      title={bot?.name ?? "Bot"}
      messages={chat.messages}
      draft={chat.draft}
      tools={chat.tools}
      running={chat.running}
      loading={chat.loading}
      error={chat.error}
      clearError={chat.clearError}
      rejected={chat.rejected}
      pending={chat.pending}
      older={chat.older}
      reveal={chat.reveal}
      showOthers={botId === settings.mainBotId}
      notice={chat.organizing ? "記憶を整理しています…" : undefined}
      onSend={(input) => {
        const sendOverride = override && !effective.missingModelId ? override : undefined;
        void chat.send({ ...input, ...(sendOverride ? { override: sendOverride } : {}) });
      }}
      onAbort={() => void api.abortBot(botId).catch(report)}
      onDraft={(text) => void api.draftBot(botId, text).catch(() => undefined)}
      composerExtra={<ModelPicker agent={bot} override={override} scope="temporary" onChange={setOverride} />}
    />
      {bot && panel === "edit" && <AgentForm kind="bot" initial={bot} onClose={() => setPanel(null)} />}
      {bot && panel === "files" && <FilesPanel agent={bot} {...(file ? { file } : {})} onClose={() => setPanel(null)} />}
      {bot && led && panel === "shared" && <FilesPanel agent={bot} shared={led} onClose={() => setPanel(null)} />}
      {bot && panel === "jobs" && <JobsPanel bot={bot} jobs={jobs.list} reload={jobs.reload} onClose={() => setPanel(null)} />}
      {bot && panel === "schedules" && <SchedulesPanel bot={bot} onClose={() => setPanel(null)} />}
      {bot && panel === "watch" && <SubscriptionsPanel bot={bot} onClose={() => setPanel(null)} />}
      {bot && panel === "memory" && <MemoryPanel bot={bot} onClose={() => setPanel(null)} />}
    </WorkspaceContext.Provider>
  );
}
