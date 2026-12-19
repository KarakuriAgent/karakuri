import { useId, useState } from "react";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import type { ToolAction, ToolPolicy, ToolProviderView } from "../lib/api";
import { ACTION_LABEL, describeRule } from "@karakuri/client";
import { cx, Input, Select, Textarea } from "../components/ui";

type Tool = ToolProviderView["tools"][number];
const ACTIONS = Object.keys(ACTION_LABEL) as ToolAction[];

/** 道具 1 つの「許可・自動・承認・禁止」と、引数の条件 */
export function PolicyEditor({ tool, value, inherit, locked, onChange }: { tool: Tool; value?: ToolPolicy; /** 決めないときの扱い */ inherit: string; /** 変えられない理由 */ locked?: string; onChange(v: ToolPolicy | undefined): void }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const args = Object.keys((tool.inputSchema.properties as Record<string, unknown> | undefined) ?? {});
  if (locked) return <p className="text-xs text-red-600 dark:text-red-400">{locked}</p>;

  const rules = value?.rules ?? [];
  const setRule = (i: number, r: ToolPolicy["rules"][number] | undefined) => value && onChange({ ...value, rules: rules.flatMap((x, j) => (j !== i ? [x] : r ? [r] : [])) });
  const add = () => {
    if (!value) return;
    onChange({ ...value, rules: [...rules, { when: [{ arg: args[0] ?? "", op: "is", values: [] }], action: "deny" }] });
    setOpen(true);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          className="!h-8 !w-auto max-w-full !text-[13px]"
          aria-label={`${tool.label ?? tool.name} の扱い`}
          value={value?.action ?? ""}
          onChange={(e) => {
            const action = e.target.value as ToolAction | "";
            if (!action && rules.length && !confirm("条件も消えます。よろしいですか？")) return;
            onChange(action ? { action, rules } : undefined);
          }}
        >
          <option value="">{inherit}</option>
          {ACTIONS.map((a) => (
            <option key={a} value={a}>
              {ACTION_LABEL[a]}
            </option>
          ))}
        </Select>
        {value && (
          <button type="button" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => (rules.length ? setOpen(!open) : add())} aria-expanded={open}>
            <SlidersHorizontal className="size-3.5" /> {rules.length ? `条件 ${rules.length} 個` : "条件を追加"}
          </button>
        )}
      </div>
      {!open && rules.map((r, i) => <p key={i} className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{describeRule(r)}</p>)}
      {open && value && (
        <div className="space-y-2">
          <datalist id={listId}>
            {args.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
          {rules.map((r, i) => (
            <div key={i} className="space-y-2 rounded-lg bg-zinc-50 p-2.5 dark:bg-zinc-800/50">
              {r.when.map((c, k) => {
                const set = (patch: Partial<typeof c> | null) => setRule(i, { ...r, when: r.when.flatMap((x, j) => (j !== k ? [x] : patch ? [{ ...x, ...patch }] : [])) });
                return (
                  <div key={k} className="flex flex-wrap items-start gap-2">
                    {k > 0 && <span className="pt-1.5 text-xs text-zinc-500">かつ</span>}
                    <Input className="!h-8 !w-36 font-mono !text-[13px]" list={listId} value={c.arg} onChange={(e) => set({ arg: e.target.value })} placeholder="引数の名前" aria-label="引数の名前" />
                    <Select className="!h-8 !w-auto !text-[13px]" value={c.op} onChange={(e) => set({ op: e.target.value as typeof c.op })} aria-label="比べ方">
                      <option value="is">が次のどれか</option>
                      <option value="like">が次の形（* は何でも）</option>
                    </Select>
                    <Textarea
                      className="!w-44 flex-1 !py-1 font-mono !text-[13px]"
                      rows={Math.min(5, Math.max(1, c.values.length))}
                      value={c.values.join("\n")}
                      onChange={(e) => set({ values: e.target.value === "" ? [] : e.target.value.split("\n") })}
                      placeholder={c.op === "like" ? "lock.*（1 行に 1 つ）" : "lock（1 行に 1 つ）"}
                      aria-label="値"
                    />
                    {r.when.length > 1 && (
                      <button type="button" className="p-1.5 text-zinc-500" onClick={() => set(null)} aria-label="この条件を外す">
                        <X className="size-4" />
                      </button>
                    )}
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                なら
                <Select className="!h-8 !w-auto !text-[13px]" value={r.action} onChange={(e) => setRule(i, { ...r, action: e.target.value as ToolAction })} aria-label="当てはまるときの扱い">
                  {ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABEL[a]}
                    </option>
                  ))}
                </Select>
                <button type="button" className="text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => setRule(i, { ...r, when: [...r.when, { arg: "", op: "is", values: [] }] })}>
                  かつ…
                </button>
                <button type="button" className={cx("ml-auto text-xs text-red-600 hover:underline dark:text-red-400")} onClick={() => setRule(i, undefined)}>
                  削除
                </button>
              </div>
            </div>
          ))}
          <button type="button" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={add}>
            <Plus className="size-3.5" /> 条件を追加
          </button>
          {tool.name === "run_command" && (
            <p className="text-xs text-amber-700 dark:text-amber-400">コマンドは、ここの条件で許可しないでください（「ls *」は「ls; rm -rf .」にも当てはまります）。下の「コマンドの設定」なら、1 つずつに分けて確かめます。</p>
          )}
          <p className="text-xs text-zinc-500">いくつも当てはまるときは、一番厳しいものになります。引数が省略されて判断できないときも、厳しい方になります。</p>
        </div>
      )}
    </div>
  );
}
