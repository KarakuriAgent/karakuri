import { useEffect, useMemo, useRef, useState } from "react";
import { Brain, CalendarClock, Clock, Eye, FolderOpen, FolderSync, Pencil, RotateCcw, SquareTerminal } from "lucide-react";
import { api, type ModelOverride } from "../lib/api";
import { ledGroup, resolveEffectiveModel, workDirOf } from "@karakuri/client";
import { useApp } from "../lib/store";
import { thinkingLabel } from "@karakuri/client";
import { Conversation } from "../chat/Conversation";
import { ModelOverridePicker } from "../chat/ModelOverridePicker";
import type { VoiceCallController } from "../chat/useVoiceCall";
import { AgentForm } from "../settings/AgentForm";
import { FilesPanel, WorkspaceContext } from "./FilesPanel";
import { JobsPanel, useJobs } from "./JobsPanel";
import { MemoryPanel } from "./MemoryPanel";
import { canSchedule, SchedulesPanel } from "./SchedulesPanel";
import { SubscriptionsPanel, WATCH_TOOL } from "./SubscriptionsPanel";
import { useBotChat } from "@karakuri/client/react";
import { useSeen, useVisible } from "@karakuri/client/react";
import { useClearNotifications } from "../lib/push";
import { useWaitingBots, WaitingBots } from "./WaitingBots";

export function BotChatView({
  botId,
  onOpenSidebar,
  voice,
}: {
  botId: string;
  onOpenSidebar(): void;
  voice: VoiceCallController;
}) {
  const { bots, models, groups, settings, voiceStatus, toolProviders, report } = useApp();
  const bot = bots.find((b) => b.id === botId)!;
  // 画面を離れる（別 Bot・別画面・リロード）と既定へ戻る一時上書き。Bot 編集で既定を変えたときもリセットする
  const [override, setOverride] = useState<ModelOverride | undefined>(undefined);
  const defaultKey = `${bot.modelId}\0${bot.thinkingLevel}`;
  const prevDefaultKey = useRef(defaultKey);
  useEffect(() => {
    if (prevDefaultKey.current !== defaultKey) {
      prevDefaultKey.current = defaultKey;
      setOverride(undefined);
    }
  }, [defaultKey]);
  const effective = useMemo(() => resolveEffectiveModel(bot, models, override), [bot, models, override]);
  const model = effective.model;
  const chat = useBotChat(botId);
  const [panel, setPanel] = useState<"edit" | "memory" | "jobs" | "watch" | "schedules" | "files" | "shared" | null>(null);
  /** 作業フォルダで最初に開くファイル（道具のカードから） */
  const [file, setFile] = useState<string>();
  const visible = useVisible();
  const jobs = useJobs(bot, visible);
  const runningJobs = jobs.list.filter((j) => j.status === "running").length;

  // オフにしても、登録済みの予定があれば、止めたり消したりできるように残す
  const scheduling = canSchedule(bot);
  const [leftover, setLeftover] = useState(false);
  useEffect(() => {
    if (!scheduling && panel === null) api.schedules(botId).then((s) => setLeftover(s.length > 0), () => {});
  }, [scheduling, botId, panel]);

  const unread = bot.state.unread && visible && !chat.loading;
  useEffect(() => {
    if (unread) api.readBot(botId).catch(() => {}); // 失敗しても、次に開いたときに既読になる
  }, [unread, botId]);

  const reset = async () => {
    if (!confirm(`「${bot.name}」との会話を最初からにしますか？\n履歴と「今やっていること」の記憶が消えます。元に戻せません。`)) return;
    try {
      await api.resetBot(botId);
    } catch (e) {
      report(e);
    }
  };

  const others = useWaitingBots(botId, botId === settings.mainBotId);
  useSeen(others);
  useClearNotifications(`/b/${encodeURIComponent(botId)}`);
  const other = others[0] && bots.find((b) => b.id === others[0]!.agentId);
  const tail = (chat.pending.length > 0 || others.length > 0) && (
    <div className="space-y-4">
      {chat.pending.map((i) => (
        <div key={i.id} className="flex flex-col items-end gap-1">
          <div className="max-w-[85%] rounded-3xl bg-(--accent) px-4 py-2 text-[15px] leading-7 whitespace-pre-wrap text-white opacity-60">
            {i.author.type !== "user" && <div className="text-xs opacity-80">{i.author.name} から</div>}
            <div className="line-clamp-6 [overflow-wrap:anywhere]">{i.text}</div>
          </div>
          <span className="inline-flex items-center gap-1 pr-2 text-xs text-zinc-500">
            <Clock className="size-3" /> {i.status === "running" ? "準備中" : "待ち"}
          </span>
        </div>
      ))}
      <WaitingBots items={others} />
    </div>
  );

  const voiceAvailable = Boolean(voiceStatus?.enabled && voiceStatus.connected);
  const hereInCall = voice.isForTarget({ kind: "bot", botId });
  const pendingTexts = new Set(chat.pending.map((i) => i.text.trim()));

  const led = ledGroup(bot, groups, settings.mainBotId);
  const workDir = workDirOf(bot, toolProviders);
  const workspace = useMemo(() => (workDir ? { workDir, open: (path: string) => (setFile(path), setPanel("files")) } : undefined), [workDir]);

  return (
    <WorkspaceContext.Provider value={workspace}>
      <Conversation
        {...chat}
        onOpenSidebar={onOpenSidebar}
        agent={bot}
        onAgent={() => setPanel("edit")}
        voiceCall={{
          available: voiceAvailable,
          active: hereInCall && voice.status === "active",
          connecting: hereInCall && voice.status === "connecting",
          phase: voice.phase,
          phaseLabel: voice.phaseLabel,
          userSpeaking: voice.userSpeaking,
          liveTranscript: pendingTexts.has(voice.liveTranscript.trim()) ? "" : voice.liveTranscript,
          micMuted: voice.micMuted,
          speakerMuted: voice.speakerMuted,
          elapsedSeconds: voice.elapsedSeconds,
          level: voice.level,
          onStart: () => {
            const sendOverride = override && !effective.missingModelId ? override : undefined;
            void voice.start({ kind: "bot", botId }, sendOverride);
          },
          onStop: () => voice.stop(),
          onToggleMic: () => voice.toggleMicMute(),
          onToggleSpeaker: () => voice.toggleSpeakerMute(),
        }}
        info={`${groups.find((g) => g.id === bot.groupId)?.name} · ${model?.name ?? bot.modelId} · 思考 ${thinkingLabel(model, effective.thinkingLevel)}${effective.isOverridden ? "（一時変更中）" : ""}`}
        note={chat.organizing ? "記憶を整理しています…" : undefined}
        status={runningJobs ? { label: `裏で ${runningJobs} 件の処理が進行中`, onClick: () => setPanel("jobs") } : undefined}
        modelControl={<ModelOverridePicker agent={bot} override={override} scope="temporary" onChange={setOverride} />}
        menu={[
          { label: "今やっていること", icon: Brain, onClick: () => setPanel("memory") },
          ...(scheduling || leftover ? [{ label: "予定", icon: CalendarClock, onClick: () => setPanel("schedules") }] : []),
          ...(workDir ? [{ label: "作業フォルダ", icon: FolderOpen, onClick: () => (setFile(undefined), setPanel("files")) }] : []),
          ...(led ? [{ label: "共有フォルダ", icon: FolderSync, onClick: () => setPanel("shared") }] : []),
          ...(jobs.list.length ? [{ label: "裏の処理", icon: SquareTerminal, onClick: () => setPanel("jobs") }] : []),
          ...(toolProviders.some((p) => p.tools.some((t) => t.name === WATCH_TOOL)) ? [{ label: "変更の見張り", icon: Eye, onClick: () => setPanel("watch") }] : []),
          { label: "Bot を編集", icon: Pencil, onClick: () => setPanel("edit") },
          { label: "会話をリセット", icon: RotateCcw, danger: true, onClick: () => void reset() },
        ]}
        tail={tail}
        elsewhere={other && { id: others[0]!.id, label: `「${other.name}」が確認を待っています${others.length > 1 ? `（ほか ${others.length - 1} 件）` : ""}` }}
        empty={
          <p className="mb-8 max-w-md text-center text-sm text-zinc-500">{bot.description || "話しかけてみましょう"}</p>
        }
        composer={{
          onSend: (i) => {
            const sendOverride = override && !effective.missingModelId ? override : undefined;
            void chat.send({ ...i, ...(sendOverride ? { override: sendOverride } : {}) });
          },
          onStop: () => void api.abortBot(botId).catch(report),
          restore: chat.rejected,
          sendWhileRunning: true,
          allowImages: !!model?.input.includes("image"),
          placeholder: `${bot.name} にメッセージを送信`,
          onDraft: (text) => void api.draftBot(botId, text).catch(() => undefined),
        }}
      />
      {panel === "edit" && <AgentForm kind="bot" initial={bot} onClose={() => setPanel(null)} />}
      {panel === "files" && <FilesPanel agent={bot} {...(file ? { file } : {})} onClose={() => setPanel(null)} />}
      {panel === "shared" && led && <FilesPanel agent={bot} shared={led} onClose={() => setPanel(null)} />}
      {panel === "jobs" && <JobsPanel bot={bot} jobs={jobs.list} reload={jobs.reload} onClose={() => setPanel(null)} />}
      {panel === "schedules" && <SchedulesPanel bot={bot} onClose={() => setPanel(null)} />}
      {panel === "watch" && <SubscriptionsPanel bot={bot} onClose={() => setPanel(null)} />}
      {panel === "memory" && <MemoryPanel bot={bot} onClose={() => setPanel(null)} />}
    </WorkspaceContext.Provider>
  );
}
