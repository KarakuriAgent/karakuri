import { invalid, systemClock, type Clock, type Schedule, type ScheduleInput, type ScheduleService, type ScheduleWhen, type ToolDefinition, type ToolDriver } from "@karakuri/core";

const LIST: ToolDefinition = {
  name: "list_schedules",
  label: "予定の一覧",
  defaultAction: "allow",
  description: "自分に登録されている予定（決まった時刻に自分が動くもの。リマインドや定期実行）を調べる。変更・停止・削除の前に、id を確かめるのに使う。",
  inputSchema: { type: "object", properties: {} },
};

const SAVE: ToolDefinition = {
  name: "save_schedule",
  label: "予定の登録・変更",
  defaultAction: "auto",
  description:
    "決まった時刻に自分が動く予定を登録する。「明日の 9 時に教えて」などのリマインドや、「毎朝」などの定期実行に使う。id を付けると、その予定を変更する（省いた項目はそのまま）。時刻は at・after_minutes・cron のどれか 1 つで指定する。登録したら、結果にある次の日時をユーザーに伝えること。",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "変更する予定の id。新しく登録するときは省く" },
      name: { type: "string", description: "短い名前。例：朝の確認" },
      at: { type: "string", description: "1 回だけ動かす日時。ユーザーのタイムゾーンで 2026-12-18T09:00 の形" },
      after_minutes: { type: "integer", minimum: 1, description: "今から何分後に 1 回だけ動かすか。「30 分後」などはこれを使う" },
      cron: { type: "string", description: "繰り返し。「分 時 日 月 曜日」の cron 式。毎日 7 時は 0 7 * * *、平日は 0 7 * * 1-5、月末は 0 9 L * *。間隔は 5 分以上" },
      instruction: { type: "string", description: "その時刻に何をするか。後で読んでも分かるように、必要なことをすべて書く" },
      command: { type: "string", description: "先に動かすコマンド（run_command と同じ場所で動く）。出力が空か、最後の行が {\"wakeAgent\": false} なら、自分は起こされない。ユーザーの承認が要る。普段は省く" },
      enabled: { type: "boolean", description: "false で停止、true で再開" },
    },
  },
};

const DELETE: ToolDefinition = {
  name: "delete_schedule",
  label: "予定の削除",
  defaultAction: "auto",
  description: "予定を削除する。しばらく止めるだけなら、save_schedule の enabled を false にする。",
  inputSchema: { type: "object", properties: { id: { type: "string", description: "list_schedules で調べた id" } }, required: ["id"] },
};

const MAX_MINUTES = 366 * 24 * 60;
const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });

/** 使わない項目に null や空の文字を入れてくるモデルがある */
function given(raw: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries((raw ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined && !(typeof v === "string" && !v.trim())));
}

function text(a: Record<string, unknown>, key: string, max: number): string | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw invalid(`${key} は文字で指定してください`);
  if (v.trim().length > max) throw invalid(`${key} は ${max} 文字までにしてください`);
  return v.trim();
}

function parseWhen(a: Record<string, unknown>, now: Date): ScheduleWhen | undefined {
  const keys = ["at", "after_minutes", "cron"].filter((k) => a[k] !== undefined);
  if (keys.length > 1) throw invalid(`時刻は 1 つだけ指定してください（${keys.join("・")} が指定されています）`);
  if (a.after_minutes !== undefined) {
    const n = Number(a.after_minutes);
    if (!Number.isInteger(n) || n < 1 || n > MAX_MINUTES) throw invalid(`after_minutes は 1 以上 ${MAX_MINUTES} 以下の整数で指定してください`);
    return { type: "once", at: new Date(now.getTime() + n * 60_000).toISOString() };
  }
  const at = text(a, "at", 50);
  if (at) return { type: "once", at };
  const expr = text(a, "cron", 200);
  return expr ? { type: "cron", expr } : undefined;
}

type Service = Pick<ScheduleService, "list" | "create" | "update" | "delete" | "describeNext">;

/** 決まった時刻に Bot を動かす予定。自分の分だけを扱える */
export function scheduleTools(o: { service: () => Service; clock?: Clock }): ToolDriver {
  const clock = o.clock ?? systemClock;

  const describe = async (s: Schedule): Promise<string> => {
    const next = await o.service().describeNext(s);
    const when = next.length ? `次は ${next.join("、")}` : s.endedAt ? "実行済み" : "停止中";
    return [
      `- ${s.id}「${s.name}」：${when}${s.when.type === "cron" ? `（繰り返し：${s.when.expr}${s.when.timezone ? ` ${s.when.timezone}` : ""}）` : ""}`,
      `  指示：${s.instruction.replace(/\s+/g, " ")}`,
      ...(s.script ? [`  先に動かすコマンド：${s.script.command.replace(/\s+/g, " ")}`] : []),
    ].join("\n");
  };

  return {
    kind: "schedule",
    needsAgent: true,
    label: "予定",
    description: "決まった時刻に Bot を動かす。リマインドと定期実行",
    multiple: false,
    system: true,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => [LIST, SAVE, DELETE],
    assess: (tool, raw) => (tool === SAVE.name && given(raw).command !== undefined ? { atLeast: "ask", reasons: ["決めた時刻に、毎回の承認なしで動くコマンドの登録"] } : undefined),
    execute: async (_p, tool, raw, ctx) => {
      const a = given(raw);
      const service = o.service();
      if (tool === LIST.name) return reply((await Promise.all((await service.list(ctx.agentId)).map(describe))).join("\n") || "登録されている予定はありません");
      const id = text(a, "id", 100);
      if (tool === DELETE.name) {
        if (!id) throw invalid("id を指定してください。list_schedules で調べられます");
        await service.delete(ctx.agentId, id);
        return reply("削除しました");
      }
      if (tool !== SAVE.name) throw invalid(`'${tool}' という道具はありません`);

      const by = { type: "bot", approved: ctx.approvedByUser === true } as const;
      const when = parseWhen(a, clock.now());
      const name = text(a, "name", 100);
      const instruction = text(a, "instruction", 4000);
      const command = text(a, "command", 4000);
      if (a.enabled !== undefined && typeof a.enabled !== "boolean") throw invalid("enabled は true か false で指定してください");
      const common = { ...(command ? { script: { command } } : {}), ...(a.enabled === undefined ? {} : { enabled: a.enabled as boolean }) };
      if (id) {
        const s = await service.update(ctx.agentId, id, { ...common, ...(name ? { name } : {}), ...(instruction ? { instruction } : {}), ...(when ? { when } : {}) }, by);
        return reply(`変更しました。\n${await describe(s)}`);
      }
      if (!name || !instruction || !when) throw invalid(`新しく登録するには、name、instruction と、時刻（at・after_minutes・cron のどれか）が要ります。足りないもの：${[!name && "name", !instruction && "instruction", !when && "時刻"].filter(Boolean).join("、")}`);
      const s = await service.create(ctx.agentId, { ...common, name, instruction, when } satisfies ScheduleInput, by);
      return reply(`登録しました。\n${await describe(s)}`);
    },
  };
}
