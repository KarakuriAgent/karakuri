// Web の bots/JobsPanel.tsx を移したもの
import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ChevronRight, Square } from "lucide-react-native";
import type { BotView, ToolJob } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Hint, Modal, mono, type IconType } from "../ui/kit";
import { useTheme } from "../ui/theme";

const POLL_MS = 5_000;
const LABEL: Record<ToolJob["status"], string> = { running: "実行中", exited: "終了", timeout: "時間切れ", stopped: "停止", failed: "失敗" };

/** 裏で動いているコマンドと、外のサーバーで続いている処理。道具を使った後と、動いている間に読み直す */
/** bot がまだ読めていないときは、空のまま */
export function useJobs(bot: BotView | undefined, visible: boolean) {
  const { api } = useClient();
  const { onEvent, toolProviders } = useApp();
  const [list, setList] = useState<ToolJob[]>([]);
  const id = bot?.id ?? "";
  const enabled = !!bot && bot.tools.some((b) => b.include.some((n) => n === "run_command" || toolProviders.find((p) => p.id === b.providerId)?.kind.startsWith("mcp-")));

  // 失敗しても、次に読み直す。通知は要らない
  const reload = useCallback(async () => setList(enabled ? await api.jobs(id).catch(() => []) : []), [api, id, enabled]);

  useEffect(() => {
    void reload();
    return onEvent((e) => {
      if (e === "ready" || (e.agentId === id && (e.event.type === "tool.completed" || e.event.type === "run.completed"))) void reload();
    });
  }, [id, onEvent, reload]);

  const active = visible && list.some((j) => j.status === "running");
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(t);
  }, [active, reload]);

  return { list, reload };
}

function duration(j: ToolJob): string {
  const s = Math.max(0, Math.round((Date.parse(j.endedAt ?? new Date().toISOString()) - Date.parse(j.startedAt)) / 1000));
  return s < 60 ? `${s} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分` : `${Math.floor(s / 3600)} 時間 ${Math.floor((s % 3600) / 60)} 分`;
}

/** Web の Square（size-3 fill-current）。止めるボタンの塗った四角 */
const FilledSquare: IconType = ({ color }) => <Square size={12} color={color} fill={color} />;

function JobRow({ botId, job, reload }: { botId: string; job: ToolJob; reload(): Promise<void> }) {
  const { api } = useClient();
  const { report } = useApp();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState<string>();
  const [stopping, setStopping] = useState(false);

  // job は読み直すたびに変わるので、動いている間は出力も続けて読む
  useEffect(() => {
    if (open) api.job(botId, job.id).then((j) => setOutput(j.output ?? ""), report);
  }, [api, open, botId, job, report]);

  const stop = async () => {
    setStopping(true);
    try {
      await api.stopJob(botId, job.id);
    } catch (e) {
      report(e);
    } finally {
      setStopping(false);
    }
    await reload();
  };

  return (
    <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
        <Pressable style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }} onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }}>
          <ChevronRight size={14} color={t.text} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: mono, fontSize: 13, color: t.text }}>
            {job.command}
          </Text>
        </Pressable>
        <Hint small>{duration(job)}</Hint>
        <Badge tone={job.status === "running" ? "blue" : job.status === "exited" && (job.remote || job.exitCode === 0) ? "green" : "zinc"}>
          {LABEL[job.status]}
          {job.status === "exited" && !job.remote && job.exitCode !== 0 && `（${job.exitCode}）`}
        </Badge>
        {job.status === "running" && (
          <Button size="sm" variant="danger" icon={FilledSquare} loading={stopping} onPress={() => void stop()}>
            停止
          </Button>
        )}
      </View>
      {open && (
        <View style={{ gap: 8, borderTopWidth: 1, borderColor: t.cardBorder, padding: 12 }}>
          <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>
            {job.command}
            {job.cwd && `\n場所：${job.cwd}`}
          </Text>
          <ScrollView nestedScrollEnabled style={{ maxHeight: 384, borderRadius: 8, backgroundColor: t.nav }} contentContainerStyle={{ padding: 12 }}>
            <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>
              {output === undefined ? "読み込んでいます…" : output || "（まだ出力はありません）"}
            </Text>
          </ScrollView>
        </View>
      )}
    </View>
  );
}

export function JobsPanel({ bot, jobs, reload, onClose }: { bot: BotView; jobs: ToolJob[]; reload(): Promise<void>; onClose(): void }) {
  return (
    <Modal open wide onClose={onClose} title={`${bot.name} の裏の処理`}>
      {jobs.length === 0 ? (
        <Hint>裏で動いている処理はありません</Hint>
      ) : (
        <View style={{ gap: 8 }}>
          {jobs.map((j) => (
            <JobRow key={j.id} botId={bot.id} job={j} reload={reload} />
          ))}
        </View>
      )}
      <Hint small>コマンドは、終わると 1 時間で消え、karakuri を再起動すると止まります。外のサーバーの処理は、終わってから 7 日残り、再起動しても待ち続けます。止めても、相手が従うとは限りません。</Hint>
    </Modal>
  );
}
