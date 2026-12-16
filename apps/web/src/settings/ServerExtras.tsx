import { useEffect, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { api, type RemoteSkillView, type ToolLogLine, type ToolPrompt, type ToolProviderView } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, cx } from "../components/ui";
import { ImportSkill } from "./ImportSkill";

/** 外のサーバーが用意した定型文・スキルと、送ってきたログ */
export function ServerExtras({ provider: p }: { provider: ToolProviderView }) {
  const { report } = useApp();
  const ready = p.enabled && (!p.login || p.login.state === "ok") && !!p.check && !p.check.error;
  const [prompts, setPrompts] = useState<ToolPrompt[]>([]);
  const [logs, setLogs] = useState<ToolLogLine[]>([]);
  const [open, setOpen] = useState<"prompts" | "skills" | "logs" | null>(null);
  const [skills, setSkills] = useState<RemoteSkillView[]>([]);
  const [importing, setImporting] = useState<RemoteSkillView>();

  // ないサーバーも多いので、あるときだけ見出しを出す。取れなくても、ほかの操作の邪魔はしない
  const loadLogs = () => (p.logs ? api.toolLogs(p.id) : Promise.resolve([]));
  useEffect(() => {
    let live = true;
    if (p.prompts && ready) api.toolPrompts(p.id).then((v) => live && setPrompts(v), () => {});
    else setPrompts([]);
    if (p.skills && ready) api.remoteSkills(p.id).then((v) => live && setSkills(v), () => {});
    else setSkills([]);
    loadLogs().then((v) => live && setLogs(v), () => {});
    return () => void (live = false);
  }, [p.id, p.prompts, p.skills, p.logs, ready, p.check?.at]);

  const toggle = (k: "prompts" | "skills" | "logs", label: string) => (
    <button className="inline-flex items-center gap-1" onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k}>
      <ChevronRight className={cx("size-3.5 transition-transform", open === k && "rotate-90")} /> {label}
    </button>
  );
  if (!prompts.length && !skills.length && !logs.length) return null;

  return (
    <div className="mt-2 text-[13px] text-zinc-600 dark:text-zinc-400">
      <div className="flex flex-wrap gap-4">
        {prompts.length > 0 && toggle("prompts", `定型文 ${prompts.length} 個`)}
        {skills.length > 0 && toggle("skills", `スキル ${skills.length} 個${skills.some((s) => s.changed) ? "（更新あり）" : ""}`)}
        {logs.length > 0 && toggle("logs", "ログ")}
      </div>
      {open === "prompts" && prompts.length > 0 && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-zinc-500">このサーバーの道具を使う Bot との会話で、入力欄の「＋」から選べます。</p>
          <ul className="space-y-1.5">
            {prompts.map((x) => (
              <li key={x.name}>
                <span className="font-medium">{x.label ?? x.name}</span>
                {x.description && <p className="text-xs text-zinc-500">{x.description}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {open === "skills" && skills.length > 0 && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-zinc-500">中身を見てから取り込むと、ほかのスキルと同じように Bot に選べます。</p>
          <ul className="space-y-2">
            {skills.map((s) => (
              <li key={s.uri} className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{s.name}</span> {s.changed ? <Badge tone="amber">更新あり</Badge> : s.local && <Badge tone="green">取り込み済み</Badge>}
                  <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{s.problem ? `取り込めません：${s.problem}` : s.description}</p>
                </div>
                {!s.problem && (!s.local || s.changed) && (
                  <Button size="sm" onClick={() => setImporting(s)}>
                    中身を見る
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {importing && (
        <ImportSkill
          providerId={p.id}
          from={p.name}
          skill={importing}
          onClose={() => setImporting(undefined)}
          onDone={() => {
            setImporting(undefined);
            void api.remoteSkills(p.id).then(setSkills, report);
          }}
        />
      )}
      {open === "logs" && logs.length > 0 && (
        <div className="mt-2 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-500">
            <span>サーバーが送ってきた警告とエラー。karakuri を再起動すると消えます。</span>
            <button className="inline-flex shrink-0 items-center gap-1 hover:underline" onClick={() => void loadLogs().then(setLogs, report)}>
              <RefreshCw className="size-3" /> 読み直す
            </button>
          </div>
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs dark:bg-zinc-950">
            {[...logs].reverse().map((l, i) => (
              <li key={i} className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                <span className="text-zinc-500">
                  {new Date(l.at).toLocaleString("ja-JP")} {l.level}
                </span>{" "}
                {l.text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
