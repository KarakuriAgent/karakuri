import { useCallback, useContext, useEffect, useLayoutEffect, useState } from "react";
import { ChevronRight, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { api, ApiError, type BotView, type ScheduleRunView, type ScheduleView } from "../lib/api";
import { dayNames, fromForm, runLabel, scheduleIdOf, toForm, whenLabel, type WhenKind } from "@karakuri/client";
import { useApp } from "../lib/store";
import { AppHostContext } from "../chat/appContext";
import { Badge, Button, Checkbox, cx, Field, Input, Modal, Select, Textarea } from "../components/ui";

const POLL_MS = 5_000;
/** 予定を変えたことを、会話のカードにも伝える */
const CHANGED = "karakuri:schedules";
const pre = "max-h-60 overflow-auto rounded-lg bg-zinc-50 p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-950";

const when = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleString("ja-JP", { ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }), month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
};

/** 「予定」の道具を選んでいる Bot だけが、予定を使える */
export const canSchedule = (bot: BotView) => bot.tools.some((b) => b.include.includes("save_schedule"));
const canScript = (bot?: BotView) => !!bot?.tools.some((b) => b.include.includes("run_command"));

function ScheduleForm({ bot, initial, onDone }: { bot: BotView; initial?: ScheduleView; onDone(saved: boolean): void }) {
  const { report } = useApp();
  const [name, setName] = useState(initial?.name ?? "");
  const [form, setForm] = useState(() => toForm(initial?.when));
  const [instruction, setInstruction] = useState(initial?.instruction ?? "");
  const [scripted, setScripted] = useState(!!initial?.script);
  const [command, setCommand] = useState(initial?.script?.command ?? "");
  const [canAddOnce, setCanAddOnce] = useState(!!initial?.canAddOnce);
  const [runs, setRuns] = useState<string[] | string>();
  const [busy, setBusy] = useState(false);
  const timezone = initial?.when.type === "cron" ? initial.when.timezone : undefined;
  const value = fromForm(form, timezone);
  const expr = value?.type === "cron" ? value.expr : undefined;
  const set = (o: Partial<typeof form>) => setForm({ ...form, ...o });

  // 保存する前に、次に動く日時を見せる
  useEffect(() => {
    setRuns(undefined);
    if (!expr) return;
    let live = true;
    const t = setTimeout(() => api.previewSchedule(expr, timezone).then((r) => live && setRuns(r.runs), (e) => live && setRuns(e instanceof ApiError ? e.message : String(e))), 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [expr, timezone]);

  const save = async () => {
    setBusy(true);
    const same = initial && JSON.stringify(toForm(initial.when)) === JSON.stringify(form);
    const script = scripted && command.trim() ? { ...initial?.script, command: command.trim() } : null;
    try {
      const body = { name: name.trim(), instruction: instruction.trim(), script, canAddOnce };
      await (initial ? api.updateSchedule(bot.id, initial.id, { ...body, ...(same ? {} : { when: value! }) }) : api.addSchedule(bot.id, { ...body, when: value! }));
      onDone(true);
    } catch (e) {
      report(e);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <Field label="名前">
        <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="朝の確認" />
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="いつ" className="w-36">
          <Select value={form.kind} onChange={(e) => set({ kind: e.target.value as WhenKind })}>
            <option value="once">1 回だけ</option>
            <option value="daily">毎日</option>
            <option value="weekly">毎週</option>
            <option value="monthly">毎月</option>
            <option value="cron">cron 式</option>
          </Select>
        </Field>
        {form.kind === "once" && (
          <Field label="日時" className="w-60">
            <Input type="datetime-local" value={form.at} onChange={(e) => set({ at: e.target.value })} />
          </Field>
        )}
        {form.kind === "monthly" && (
          <Field label="日" className="w-28">
            <Select value={form.day} onChange={(e) => set({ day: e.target.value })}>
              {Array.from({ length: 31 }, (_, i) => (
                <option key={i} value={String(i + 1)}>
                  {i + 1} 日
                </option>
              ))}
              <option value="L">末日</option>
            </Select>
          </Field>
        )}
        {(form.kind === "daily" || form.kind === "weekly" || form.kind === "monthly") && (
          <Field label="時刻" className="w-32">
            <Input type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
          </Field>
        )}
        {form.kind === "cron" && (
          <Field label="分 時 日 月 曜日" className="w-60">
            <Input className="font-mono" value={form.expr} maxLength={200} onChange={(e) => set({ expr: e.target.value })} />
          </Field>
        )}
      </div>
      {form.kind === "weekly" && (
        <div className="flex flex-wrap gap-3" role="group" aria-label="曜日">
          {dayNames.map((d, i) => (
            <Checkbox key={d} label={d} checked={form.days.includes(i)} onChange={(on) => set({ days: on ? [...form.days, i] : form.days.filter((x) => x !== i) })} />
          ))}
        </div>
      )}
      {runs && (typeof runs === "string" ? <p className="text-xs text-red-600 dark:text-red-400">{runs}</p> : <p className="text-xs text-zinc-500">次は {runs.map(when).join("、")}</p>)}
      <Field label="何をするか">
        <Textarea rows={3} value={instruction} maxLength={4000} onChange={(e) => setInstruction(e.target.value)} placeholder="例: 今日の予定を確かめて、移動が要るものを教えて" />
      </Field>
      {canScript(bot) || scripted ? (
        <>
          <Checkbox label="先にスクリプトを動かし、必要なときだけ Bot を起こす" checked={scripted} onChange={setScripted} />
          {scripted && (
            <Field label="コマンド" hint='この Bot の「コマンドの実行」の設定で動きます。出力が空か、最後の行が {"wakeAgent": false} なら、Bot は動きません。それ以外は、出力を添えて Bot を動かします。'>
              <Textarea rows={2} className="font-mono text-xs" value={command} maxLength={4000} onChange={(e) => setCommand(e.target.value)} placeholder="python3 check.py" />
            </Field>
          )}
        </>
      ) : (
        <p className="text-xs text-zinc-500">Bot に「コマンドの実行」を選ぶと、先にスクリプトを動かして、必要なときだけ Bot を起こせます。</p>
      )}
      {(canSchedule(bot) || canAddOnce) && <Checkbox label="この予定から、1 回だけの予定を登録できる" checked={canAddOnce} onChange={setCanAddOnce} />}
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={() => onDone(false)}>
          キャンセル
        </Button>
        <Button size="sm" variant="primary" loading={busy} disabled={!name.trim() || !instruction.trim() || !value || (scripted && !command.trim())} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}

function Runs({ s }: { s: ScheduleView }) {
  const { report } = useApp();
  const [runs, setRuns] = useState<ScheduleRunView[]>();
  // s は読み直すたびに変わるので、記録も続けて読む
  useEffect(() => void api.scheduleRuns(s.agentId, s.id).then(setRuns, report), [s, report]);
  if (!runs) return <p className="text-xs text-zinc-500">読み込んでいます…</p>;
  if (!runs.length) return <p className="text-xs text-zinc-500">まだ動いていません</p>;
  return (
    <ul className="space-y-2">
      {runs.map((r) => {
        const l = runLabel(r);
        const late = Date.parse(r.startedAt) - Date.parse(r.dueAt) >= 120_000;
        const error = r.reason ?? r.outcome?.error;
        return (
          <li key={r.id} className="space-y-1.5 rounded-lg border border-zinc-200 p-2.5 text-sm dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <span>{when(r.dueAt)}</span>
              <Badge tone={l.tone}>{l.text}</Badge>
              {r.trigger === "manual" && <span className="text-xs text-zinc-500">今すぐ実行</span>}
              {late && r.status !== "skipped" && <span className="text-xs text-zinc-500">{when(r.startedAt)} に開始</span>}
            </div>
            {error && <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{error}</p>}
            {r.reply && <p className="line-clamp-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{r.reply}</p>}
            {r.script && (r.script.output || r.script.stderr) && (
              <details className="text-xs text-zinc-500">
                <summary className="cursor-pointer">スクリプトの出力{r.script.exitCode !== undefined && `（終了コード ${r.script.exitCode}、${(r.script.durationMs / 1000).toFixed(1)} 秒）`}</summary>
                {r.script.output && <pre className={cx(pre, "mt-1")}>{r.script.output}</pre>}
                {r.script.stderr && <pre className={cx(pre, "mt-1 text-red-600 dark:text-red-400")}>{r.script.stderr}</pre>}
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** onDelete は、削除のボタンがほかにない場所で渡す */
function ConfirmInstruction({ s, onDone, onDelete }: { s: ScheduleView; onDone(): void; onDelete?(): void }) {
  const { report } = useApp();
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await api.confirmSchedule(s.agentId, s.id, s.instruction);
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
    onDone();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      <span className="min-w-0 flex-1 basis-60">Bot が書いた指示です。確認するまで、何かを変更する操作は自動判定で止まりやすくなります。{onDelete && "確認しなくても、予定は動きます。"}</span>
      {onDelete && (
        <Button size="sm" variant="danger" disabled={busy} onClick={onDelete}>
          予定を削除
        </Button>
      )}
      <Button size="sm" loading={busy} onClick={() => void confirm()}>
        内容を確認した
      </Button>
    </div>
  );
}

/** bot を省くと、すべての Bot の分 */
export function ScheduleList({ bot }: { bot?: BotView }) {
  const { bots, report } = useApp();
  const [items, setItems] = useState<ScheduleView[]>();
  const [editing, setEditing] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const botId = bot?.id;

  const reload = useCallback(() => (botId ? api.schedules(botId) : api.allSchedules()).then(setItems), [botId]);
  useEffect(() => {
    reload().catch(report);
    const t = setInterval(() => void reload().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [reload, report]);

  const changed = () => {
    window.dispatchEvent(new Event(CHANGED));
    return reload().catch(report);
  };
  const act = (fn: () => Promise<unknown>) => void fn().then(changed, report);
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) void changed();
  };

  return (
    <>
      {bot && !canSchedule(bot) && <p className="text-sm text-zinc-500">この Bot は「予定」の道具がオフです。登録済みの予定は動き続けます。追加するには、Bot の編集画面でオンにしてください。</p>}
      {bot &&
        canSchedule(bot) &&
        (editing === "new" ? (
          <ScheduleForm bot={bot} onDone={done} />
        ) : (
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEditing("new")}>
            追加
          </Button>
        ))}
      <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {items?.map((s) => {
          const owner = bots.find((b) => b.id === s.agentId);
          if (editing === s.id && owner)
            return (
              <li key={s.id} className="p-3">
                <ScheduleForm bot={owner} initial={s} onDone={done} />
              </li>
            );
          const last = s.lastRun && runLabel(s.lastRun);
          return (
            <li key={s.id} className="space-y-2 p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{s.name}</span>
                    {!bot && <span className="text-xs text-zinc-500">{owner?.name ?? s.agentId}</span>}
                    {s.endedAt ? <Badge>実行済み</Badge> : !s.enabled && <Badge>停止中</Badge>}
                    {s.problem && <Badge tone="red">動かせません</Badge>}
                  </div>
                  <p className="text-xs text-zinc-500">
                    {whenLabel(s.when)}
                    {s.script && " ・ スクリプトあり"}
                    {s.canAddOnce && " ・ 予定の登録可"}
                    {s.nextRunAt && ` ・ 次は ${when(s.nextRunAt)}`}
                  </p>
                  <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{s.instruction}</p>
                  {s.problem && <p className="text-xs text-red-600 dark:text-red-400">{s.problem}</p>}
                </div>
                <Button size="sm" variant="ghost" aria-label="今すぐ実行" title="今すぐ実行" icon={<Play className="size-3.5" />} onClick={() => act(() => api.runSchedule(s.agentId, s.id))} />
                <Button size="sm" variant="ghost" aria-label="編集" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(s.id)} />
                <Button size="sm" variant="danger" aria-label="削除" icon={<Trash2 className="size-3.5" />} onClick={() => confirm(`「${s.name}」を削除しますか？実行の記録も消えます。`) && act(() => api.deleteSchedule(s.agentId, s.id))} />
              </div>
              {s.instructionBy === "bot" && !s.endedAt && <ConfirmInstruction s={s} onDone={() => void changed()} />}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {!s.endedAt && <Checkbox label="有効" checked={s.enabled} onChange={(enabled) => act(() => api.updateSchedule(s.agentId, s.id, { enabled }))} />}
                <button className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" onClick={() => setOpened(opened === s.id ? null : s.id)} aria-expanded={opened === s.id}>
                  <ChevronRight className={cx("size-3 transition-transform", opened === s.id && "rotate-90")} />
                  実行の記録{last && `（前回 ${when(s.lastRun!.dueAt)}：${last.text}）`}
                </button>
              </div>
              {opened === s.id && <Runs s={s} />}
            </li>
          );
        })}
        {items?.length === 0 && <li className="px-3 py-6 text-center text-sm text-zinc-500">まだありません</li>}
      </ul>
    </>
  );
}

export function SchedulesPanel({ bot, onClose }: { bot: BotView; onClose(): void }) {
  return (
    <Modal open wide onClose={onClose} title={`${bot.name} の予定`}>
      <p className="text-sm text-zinc-500">決めた時刻に、書いておいた指示で Bot が動きます。承認が必要な操作があると、許可するまでその Bot は次の仕事を始められません。使う道具は「許可」か「自動」にしておくと安心です。</p>
      <ScheduleList bot={bot} />
    </Modal>
  );
}

/** Bot が予定を登録した結果のカードに添える、今の予定の様子 */
export function SavedSchedule({ result }: { result: string }) {
  const { onEvent, report } = useApp();
  const host = useContext(AppHostContext);
  const [s, setS] = useState<ScheduleView>();
  const id = scheduleIdOf(result);
  const load = useCallback(() => {
    // 消されていれば、何も出さない
    if (id) api.allSchedules().then((all) => setS(all.find((x) => x.id === id)), () => {});
  }, [id]);
  useEffect(() => {
    load();
    window.addEventListener(CHANGED, load);
    const off = onEvent((e) => {
      if (e === "ready" || e.event.type === "run.completed") load();
    });
    return () => {
      window.removeEventListener(CHANGED, load);
      off();
    };
  }, [load, onEvent]);
  // 後から読み込んで高さが変わるので、末尾を見ていれば追いかけてもらう
  useLayoutEffect(() => host?.resized(), [host, s]);
  // 1 回だけの予定は、ほとんどが知らせるだけなので、ここでは聞かない（予定の画面で確認できる）
  if (!s || s.instructionBy !== "bot" || s.when.type === "once") return null;
  const changed = () => {
    load();
    window.dispatchEvent(new Event(CHANGED));
  };
  return (
    <div className="mt-2 w-fit max-w-full space-y-2 rounded-xl border border-zinc-200 p-3 text-[13px] sm:max-w-[85%] dark:border-zinc-800">
      <p>
        <span className="font-medium">{s.name}</span>
        <span className="ml-2 text-xs text-zinc-500">
          {whenLabel(s.when)}
          {s.nextRunAt ? ` ・ 次は ${when(s.nextRunAt)}` : " ・ 停止中"}
        </span>
      </p>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{s.instruction}</p>
      <ConfirmInstruction
        s={s}
        onDone={changed}
        onDelete={() => confirm(`「${s.name}」を削除しますか？実行の記録も消えます。`) && void api.deleteSchedule(s.agentId, s.id).then(changed, report)}
      />
    </div>
  );
}
