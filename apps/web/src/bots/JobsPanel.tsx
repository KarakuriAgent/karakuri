import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Square } from "lucide-react";
import { api, type BotView, type ToolJob } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, cx, Modal } from "../components/ui";

const POLL_MS = 5_000;
const LABEL: Record<ToolJob["status"], string> = { running: "実行中", exited: "終了", timeout: "時間切れ", stopped: "停止", failed: "失敗" };

/** 裏で動いているコマンドと、外のサーバーで続いている処理。道具を使った後と、動いている間に読み直す */
export function useJobs(bot: BotView, visible: boolean) {
  const { onEvent, toolProviders } = useApp();
  const [list, setList] = useState<ToolJob[]>([]);
  const id = bot.id;
  const enabled = bot.tools.some((b) => b.include.some((n) => n === "run_command" || toolProviders.find((p) => p.id === b.providerId)?.kind.startsWith("mcp-")));

  // 失敗しても、次に読み直す。通知は要らない
  const reload = useCallback(async () => setList(enabled ? await api.jobs(id).catch(() => []) : []), [id, enabled]);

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

function JobRow({ botId, job, reload }: { botId: string; job: ToolJob; reload(): Promise<void> }) {
  const { report } = useApp();
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState<string>();
  const [stopping, setStopping] = useState(false);

  // job は読み直すたびに変わるので、動いている間は出力も続けて読む
  useEffect(() => {
    if (open) api.job(botId, job.id).then((j) => setOutput(j.output ?? ""), report);
  }, [open, botId, job, report]);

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
    <li className="rounded-lg border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-2 px-3 py-2">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronRight className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
          <code className="truncate text-[13px]">{job.command}</code>
        </button>
        <span className="shrink-0 text-xs text-zinc-500">{duration(job)}</span>
        <Badge tone={job.status === "running" ? "blue" : job.status === "exited" && (job.remote || job.exitCode === 0) ? "green" : "zinc"}>
          {LABEL[job.status]}
          {job.status === "exited" && !job.remote && job.exitCode !== 0 && `（${job.exitCode}）`}
        </Badge>
        {job.status === "running" && (
          <Button size="sm" variant="danger" icon={<Square className="size-3 fill-current" />} loading={stopping} onClick={() => void stop()}>
            停止
          </Button>
        )}
      </div>
      {open && (
        <div className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
          <pre className="font-mono text-xs whitespace-pre-wrap text-zinc-500 [overflow-wrap:anywhere]">
            {job.command}
            {job.cwd && `\n場所：${job.cwd}`}
          </pre>
          <pre className="max-h-96 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-950">{output === undefined ? "読み込んでいます…" : output || "（まだ出力はありません）"}</pre>
        </div>
      )}
    </li>
  );
}

export function JobsPanel({ bot, jobs, reload, onClose }: { bot: BotView; jobs: ToolJob[]; reload(): Promise<void>; onClose(): void }) {
  return (
    <Modal open wide onClose={onClose} title={`${bot.name} の裏の処理`}>
      {jobs.length === 0 ? (
        <p className="text-sm text-zinc-500">裏で動いている処理はありません</p>
      ) : (
        <ul className="space-y-2">
          {jobs.map((j) => (
            <JobRow key={j.id} botId={bot.id} job={j} reload={reload} />
          ))}
        </ul>
      )}
      <p className="text-xs text-zinc-500">コマンドは、終わると 1 時間で消え、karakuri を再起動すると止まります。外のサーバーの処理は、終わってから 7 日残り、再起動しても待ち続けます。止めても、相手が従うとは限りません。</p>
    </Modal>
  );
}
