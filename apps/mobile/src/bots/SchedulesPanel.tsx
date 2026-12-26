// Web の bots/SchedulesPanel.tsx を移したもの
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, useColorScheme, View } from "react-native";
import { ChevronRight, Pencil, Play, Plus, Trash2 } from "lucide-react-native";
import { ApiError, dayNames, fromForm, runLabel, scheduleIdOf, toForm, whenLabel, type BotView, type ScheduleRunView, type ScheduleView, type WhenKind } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Checkbox, confirmAsk, Field, Hint, Input, Modal, mono, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { DateTimeField } from "../ui/DateTimeField";

const POLL_MS = 5_000;

/** 予定を変えたことを、会話のカードにも伝える（Web の window のイベントの代わり） */
const listeners = new Set<() => void>();
const announce = () => listeners.forEach((fn) => fn());
const onChanged = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const when = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleString("ja-JP", { ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }), month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
};

/** 「予定」の道具を選んでいる Bot だけが、予定を使える */
export const canSchedule = (bot: BotView) => bot.tools.some((b) => b.include.includes("save_schedule"));
const canScript = (bot?: BotView) => !!bot?.tools.some((b) => b.include.includes("run_command"));

const KINDS: { value: WhenKind; label: string }[] = [
  { value: "once", label: "1 回だけ" },
  { value: "daily", label: "毎日" },
  { value: "weekly", label: "毎週" },
  { value: "monthly", label: "毎月" },
  { value: "cron", label: "cron 式" },
];
const DAYS = [...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} 日` })), { value: "L", label: "末日" }];

/** Web の <details>。押すと中を開く */
function Details({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 4 }}>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <ChevronRight size={12} color={t.subtle} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        <Hint small style={{ flex: 1 }}>
          {summary}
        </Hint>
      </Pressable>
      {open && children}
    </View>
  );
}

function Pre({ children, error }: { children: string; error?: boolean }) {
  const t = useTheme();
  return (
    <ScrollView nestedScrollEnabled style={{ maxHeight: 240, borderRadius: 8, backgroundColor: t.nav }} contentContainerStyle={{ padding: 8 }}>
      <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: error ? t.danger : t.subtle }}>
        {children}
      </Text>
    </ScrollView>
  );
}

function ScheduleForm({ bot, initial, onDone }: { bot: BotView; initial?: ScheduleView; onDone(saved: boolean): void }) {
  const { api } = useClient();
  const { report } = useApp();
  const t = useTheme();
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
  // 1 回だけの日時は、日付と時刻に分けて書く（form.at は 2026-12-31T09:00 の形）
  const atDate = form.at.slice(0, 10);
  const atTime = form.at.slice(11, 16);
  const setAt = (d: string, tm: string) => set({ at: d || tm ? `${d}T${tm}` : "" });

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
  }, [api, expr, timezone]);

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
    <View style={{ gap: 12 }}>
      <Field label="名前">
        <Input value={name} maxLength={100} onChangeText={setName} placeholder="朝の確認" />
      </Field>
      {/* Web と同じく、幅を決めた欄を横に並べ、入りきらなければ折り返す */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: 12 }}>
        <Field label="いつ" style={{ width: 144 }}>
          <Select title="いつ" value={form.kind} options={KINDS} onChange={(kind) => set({ kind })} />
        </Field>
        {form.kind === "once" && (
          <Field label="日時" style={{ width: 240 }}>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <DateTimeField mode="date" style={{ flex: 1 }} value={atDate} onChange={(d) => setAt(d, atTime)} placeholder="2026-12-31" accessibilityLabel="日付" />
              <DateTimeField mode="time" style={{ width: 96 }} value={atTime} onChange={(tm) => setAt(atDate, tm)} placeholder="09:00" accessibilityLabel="時刻" />
            </View>
          </Field>
        )}
        {form.kind === "monthly" && (
          <Field label="日" style={{ width: 112 }}>
            <Select title="日" value={form.day} options={DAYS} onChange={(day) => set({ day })} />
          </Field>
        )}
        {(form.kind === "daily" || form.kind === "weekly" || form.kind === "monthly") && (
          <Field label="時刻" style={{ width: 128 }}>
            <DateTimeField mode="time" value={form.time} onChange={(time) => set({ time })} placeholder="07:00" accessibilityLabel="時刻" />
          </Field>
        )}
        {form.kind === "cron" && (
          <Field label="分 時 日 月 曜日" style={{ width: 240 }}>
            <Input style={{ fontFamily: mono }} value={form.expr} maxLength={200} onChangeText={(v) => set({ expr: v })} autoCapitalize="none" autoCorrect={false} />
          </Field>
        )}
      </View>
      {form.kind === "weekly" && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }} accessibilityLabel="曜日">
          {dayNames.map((d, i) => (
            <Checkbox key={d} label={d} checked={form.days.includes(i)} onChange={(on) => set({ days: on ? [...form.days, i] : form.days.filter((x) => x !== i) })} />
          ))}
        </View>
      )}
      {runs && (typeof runs === "string" ? <Text style={{ fontSize: 12, lineHeight: 16, color: t.danger }}>{runs}</Text> : <Hint small>次は {runs.map(when).join("、")}</Hint>)}
      <Field label="何をするか">
        <Textarea rows={3} value={instruction} maxLength={4000} onChangeText={setInstruction} placeholder="例: 今日の予定を確かめて、移動が要るものを教えて" />
      </Field>
      {canScript(bot) || scripted ? (
        <>
          <Checkbox label="先にスクリプトを動かし、必要なときだけ Bot を起こす" checked={scripted} onChange={setScripted} />
          {scripted && (
            <Field label="コマンド" hint='この Bot の「コマンドの実行」の設定で動きます。出力が空か、最後の行が {"wakeAgent": false} なら、Bot は動きません。それ以外は、出力を添えて Bot を動かします。'>
              <Textarea rows={2} style={{ fontFamily: mono, fontSize: 12 }} value={command} maxLength={4000} onChangeText={setCommand} placeholder="python3 check.py" autoCapitalize="none" autoCorrect={false} />
            </Field>
          )}
        </>
      ) : (
        <Hint small>Bot に「コマンドの実行」を選ぶと、先にスクリプトを動かして、必要なときだけ Bot を起こせます。</Hint>
      )}
      {(canSchedule(bot) || canAddOnce) && <Checkbox label="この予定から、1 回だけの予定を登録できる" checked={canAddOnce} onChange={setCanAddOnce} />}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button size="sm" onPress={() => onDone(false)}>
          キャンセル
        </Button>
        <Button size="sm" variant="primary" loading={busy} disabled={!name.trim() || !instruction.trim() || !value || (scripted && !command.trim())} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </View>
  );
}

function Runs({ s }: { s: ScheduleView }) {
  const { api } = useClient();
  const { report } = useApp();
  const t = useTheme();
  const [runs, setRuns] = useState<ScheduleRunView[]>();
  // s は読み直すたびに変わるので、記録も続けて読む
  useEffect(() => void api.scheduleRuns(s.agentId, s.id).then(setRuns, report), [api, s, report]);
  if (!runs) return <Hint small>読み込んでいます…</Hint>;
  if (!runs.length) return <Hint small>まだ動いていません</Hint>;
  return (
    <View style={{ gap: 8 }}>
      {runs.map((r) => {
        const l = runLabel(r);
        const late = Date.parse(r.startedAt) - Date.parse(r.dueAt) >= 120_000;
        const error = r.reason ?? r.outcome?.error;
        return (
          <View key={r.id} style={{ gap: 6, borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8, padding: 10 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Txt>{when(r.dueAt)}</Txt>
              <Badge tone={l.tone}>{l.text}</Badge>
              {r.trigger === "manual" && <Hint small>今すぐ実行</Hint>}
              {late && r.status !== "skipped" && <Hint small>{when(r.startedAt)} に開始</Hint>}
            </View>
            {error && <Hint small>{error}</Hint>}
            {r.reply && <Txt numberOfLines={6}>{r.reply}</Txt>}
            {r.script && (r.script.output || r.script.stderr) && (
              <Details summary={`スクリプトの出力${r.script.exitCode !== undefined ? `（終了コード ${r.script.exitCode}、${(r.script.durationMs / 1000).toFixed(1)} 秒）` : ""}`}>
                {r.script.output ? <Pre>{r.script.output}</Pre> : null}
                {r.script.stderr ? <Pre error>{r.script.stderr}</Pre> : null}
              </Details>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** onDelete は、削除のボタンがほかにない場所で渡す */
function ConfirmInstruction({ s, onDone, onDelete }: { s: ScheduleView; onDone(): void; onDelete?(): void }) {
  const { api } = useClient();
  const { report } = useApp();
  // bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200
  const c = useColorScheme() === "dark" ? { bg: "#451a0366", fg: "#fde68a" } : { bg: "#fffbeb", fg: "#78350f" };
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
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, borderRadius: 8, backgroundColor: c.bg, padding: 10 }}>
      <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, fontSize: 12, lineHeight: 16, color: c.fg }}>
        Bot が書いた指示です。確認するまで、何かを変更する操作は自動判定で止まりやすくなります。{onDelete && "確認しなくても、予定は動きます。"}
      </Text>
      {onDelete && (
        <Button size="sm" variant="danger" disabled={busy} onPress={onDelete}>
          予定を削除
        </Button>
      )}
      <Button size="sm" loading={busy} onPress={() => void confirm()}>
        内容を確認した
      </Button>
    </View>
  );
}

/** bot を省くと、すべての Bot の分 */
export function ScheduleList({ bot }: { bot?: BotView }) {
  const { api } = useClient();
  const { bots, report } = useApp();
  const t = useTheme();
  const [items, setItems] = useState<ScheduleView[]>();
  const [editing, setEditing] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const botId = bot?.id;

  const reload = useCallback(() => (botId ? api.schedules(botId) : api.allSchedules()).then(setItems), [api, botId]);
  useEffect(() => {
    reload().catch(report);
    const t = setInterval(() => void reload().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [reload, report]);

  const changed = () => {
    announce();
    return reload().catch(report);
  };
  const act = (fn: () => Promise<unknown>) => void fn().then(changed, report);
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) void changed();
  };

  return (
    <View style={{ gap: 16 }}>
      {bot && !canSchedule(bot) && <Hint>この Bot は「予定」の道具がオフです。登録済みの予定は動き続けます。追加するには、Bot の編集画面でオンにしてください。</Hint>}
      {bot &&
        canSchedule(bot) &&
        (editing === "new" ? (
          <ScheduleForm bot={bot} onDone={done} />
        ) : (
          <Button size="sm" icon={Plus} onPress={() => setEditing("new")}>
            追加
          </Button>
        ))}
      <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, overflow: "hidden" }}>
        {items?.map((s, i) => {
          const owner = bots.find((b) => b.id === s.agentId);
          const sep = i > 0 ? { borderTopWidth: 1, borderColor: t.cardBorder } : undefined;
          if (editing === s.id && owner)
            return (
              <View key={s.id} style={[{ padding: 12 }, sep]}>
                <ScheduleForm bot={owner} initial={s} onDone={done} />
              </View>
            );
          const last = s.lastRun && runLabel(s.lastRun);
          return (
            <View key={s.id} style={[{ gap: 8, padding: 12 }, sep]}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <Txt style={{ fontWeight: "500" }}>{s.name}</Txt>
                    {!bot && <Hint small>{owner?.name ?? s.agentId}</Hint>}
                    {s.endedAt ? <Badge>実行済み</Badge> : !s.enabled && <Badge>停止中</Badge>}
                    {s.problem && <Badge tone="red">動かせません</Badge>}
                  </View>
                  <Hint small>
                    {whenLabel(s.when)}
                    {s.script && " ・ スクリプトあり"}
                    {s.canAddOnce && " ・ 予定の登録可"}
                    {s.nextRunAt && ` ・ 次は ${when(s.nextRunAt)}`}
                  </Hint>
                  <Txt>{s.instruction}</Txt>
                  {s.problem && <Text style={{ fontSize: 12, lineHeight: 16, color: t.danger }}>{s.problem}</Text>}
                </View>
                <Button size="sm" variant="ghost" accessibilityLabel="今すぐ実行" icon={Play} onPress={() => act(() => api.runSchedule(s.agentId, s.id))} />
                <Button size="sm" variant="ghost" accessibilityLabel="編集" icon={Pencil} onPress={() => setEditing(s.id)} />
                <Button
                  size="sm"
                  variant="danger"
                  accessibilityLabel="削除"
                  icon={Trash2}
                  onPress={async () => {
                    if (await confirmAsk(`「${s.name}」を削除しますか？実行の記録も消えます。`, { ok: "削除", destructive: true })) act(() => api.deleteSchedule(s.agentId, s.id));
                  }}
                />
              </View>
              {s.instructionBy === "bot" && !s.endedAt && <ConfirmInstruction s={s} onDone={() => void changed()} />}
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 4 }}>
                {!s.endedAt && <Checkbox label="有効" checked={s.enabled} onChange={(enabled) => act(() => api.updateSchedule(s.agentId, s.id, { enabled }))} />}
                <Pressable onPress={() => setOpened(opened === s.id ? null : s.id)} accessibilityRole="button" accessibilityState={{ expanded: opened === s.id }} style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}>
                  <ChevronRight size={12} color={t.subtle} style={{ transform: [{ rotate: opened === s.id ? "90deg" : "0deg" }] }} />
                  <Hint small style={{ flexShrink: 1 }}>
                    実行の記録{last && `（前回 ${when(s.lastRun!.dueAt)}：${last.text}）`}
                  </Hint>
                </Pressable>
              </View>
              {opened === s.id && <Runs s={s} />}
            </View>
          );
        })}
        {items?.length === 0 && <Hint style={{ paddingHorizontal: 12, paddingVertical: 24, textAlign: "center" }}>まだありません</Hint>}
      </View>
    </View>
  );
}

export function SchedulesPanel({ bot, onClose }: { bot: BotView; onClose(): void }) {
  return (
    <Modal open wide onClose={onClose} title={`${bot.name} の予定`}>
      <Hint>決めた時刻に、書いておいた指示で Bot が動きます。承認が必要な操作があると、許可するまでその Bot は次の仕事を始められません。使う道具は「許可」か「自動」にしておくと安心です。</Hint>
      <ScheduleList bot={bot} />
    </Modal>
  );
}

/** Bot が予定を登録した結果のカードに添える、今の予定の様子 */
export function SavedSchedule({ result }: { result: string }) {
  const { api } = useClient();
  const { onEvent, report } = useApp();
  const t = useTheme();
  const [s, setS] = useState<ScheduleView>();
  const id = scheduleIdOf(result);
  const load = useCallback(() => {
    // 消されていれば、何も出さない
    if (id) api.allSchedules().then((all) => setS(all.find((x) => x.id === id)), () => {});
  }, [api, id]);
  useEffect(() => {
    load();
    const offChanged = onChanged(load);
    const off = onEvent((e) => {
      if (e === "ready" || e.event.type === "run.completed") load();
    });
    return () => {
      offChanged();
      off();
    };
  }, [load, onEvent]);
  // 1 回だけの予定は、ほとんどが知らせるだけなので、ここでは聞かない（予定の画面で確認できる）
  if (!s || s.instructionBy !== "bot" || s.when.type === "once") return null;
  const changed = () => {
    load();
    announce();
  };
  return (
    <View style={{ marginTop: 8, gap: 8, alignSelf: "flex-start", maxWidth: "100%", borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 12 }}>
      <Txt style={{ fontSize: 13, lineHeight: 19 }}>
        <Text style={{ fontWeight: "500" }}>{s.name}</Text>
        <Text style={{ fontSize: 12, color: t.subtle }}>
          {"  "}
          {whenLabel(s.when)}
          {s.nextRunAt ? ` ・ 次は ${when(s.nextRunAt)}` : " ・ 停止中"}
        </Text>
      </Txt>
      <Txt style={{ fontSize: 13, lineHeight: 19 }}>{s.instruction}</Txt>
      <ConfirmInstruction
        s={s}
        onDone={changed}
        onDelete={async () => {
          if (await confirmAsk(`「${s.name}」を削除しますか？実行の記録も消えます。`, { ok: "削除", destructive: true })) void api.deleteSchedule(s.agentId, s.id).then(changed, report);
        }}
      />
    </View>
  );
}
