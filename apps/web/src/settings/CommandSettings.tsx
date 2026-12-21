import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Plus, X } from "lucide-react";
import { DANGER_EXAMPLES, DANGER_KINDS, DANGER_LABELS, FILE_TOOL_NAMES, MIN_SECRET_CHARS, SAFE_COMMANDS } from "@karakuri/tools-command/catalog";
import { api, type ToolAction } from "../lib/api";
import { isOpenEnded, type CommandSettings } from "@karakuri/client";
import { ACTION_LABEL } from "@karakuri/client";
import { useApp } from "../lib/store";
import { Checkbox, cx, Field, Input, Select, Textarea } from "../components/ui";

const ACTIONS = Object.keys(ACTION_LABEL) as ToolAction[];
const small = "!h-8 !text-[13px]";
const caution = "text-xs text-amber-700 dark:text-amber-400";

function ActionSelect({ value, onChange, label }: { value: ToolAction; onChange(v: ToolAction): void; label: string }) {
  return (
    <Select className={cx(small, "!w-auto shrink-0")} value={value} onChange={(e) => onChange(e.target.value as ToolAction)} aria-label={label}>
      {ACTIONS.map((a) => (
        <option key={a} value={a}>
          {ACTION_LABEL[a]}
        </option>
      ))}
    </Select>
  );
}

const Group = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <div className="space-y-2">
    <div>
      <p className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">{title}</p>
      {hint && <p className="text-xs text-zinc-500">{hint}</p>}
    </div>
    {children}
  </div>
);

const Add = ({ onClick, children }: { onClick(): void; children: ReactNode }) => (
  <button type="button" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={onClick}>
    <Plus className="size-3.5" /> {children}
  </button>
);

const Remove = ({ onClick, label }: { onClick(): void; label: string }) => (
  <button type="button" className="shrink-0 p-1.5 text-zinc-500" onClick={onClick} aria-label={label}>
    <X className="size-4" />
  </button>
);

/** コマンドとファイルの道具の、この Bot だけの設定 */
export function CommandSettingsEditor({
  value: raw,
  onChange,
  agentId,
  secrets,
  onSecrets,
  tools,
}: {
  value: Record<string, unknown>;
  onChange(v: Record<string, unknown>): void;
  /** この Bot が選んだ道具。コマンドだけの設定は、run_command を選んだときに出す */
  tools: string[];
  agentId?: string;
  secrets: Record<string, string>;
  onSecrets(v: Record<string, string>): void;
}) {
  const { report } = useApp();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const s = raw as CommandSettings;
  const set = (patch: CommandSettings) => onChange({ ...s, ...patch } as Record<string, unknown>);
  const env = s.env ?? [];
  const commands = s.commands ?? [];
  const disabled = s.disabledSafe ?? [];
  const runs = tools.includes("run_command");
  const files = tools.some((n) => FILE_TOOL_NAMES.includes(n));
  const title = runs && files ? "コマンドとファイルの設定" : runs ? "コマンドの設定" : "ファイルの設定";

  useEffect(() => {
    if (open && agentId) api.agentSecrets(agentId).then((l) => setSaved(l.filter((x) => x.saved).map((x) => x.name)), report);
  }, [open, agentId, report]);

  const replace = <T,>(list: T[], i: number, v: T | undefined) => list.flatMap((x, j) => (j !== i ? [x] : v === undefined ? [] : [v]));

  return (
    <div className="border-t border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
      <button type="button" className="flex w-full items-center gap-2 text-left text-sm" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="shrink-0 font-medium">{title}</span>
        <span className="truncate text-xs text-zinc-500">
          {s.workDir ?? "専用のフォルダを自動で用意します"}{runs && ` · ネット${s.network ? "につなぐ" : "なし"}`}
        </span>
      </button>
      {open && (
        <div className="mt-3 space-y-5">
          <Group title="使えるフォルダ" hint="ここに書いた場所のほかは、読むことも書くこともできません。/ か ~/ から始まる形で書きます。.env や鍵（*.pem、id_rsa など）、秘密が入っていそうなファイルは、ここに書いたフォルダの中でも読み書きできません。">
            <Field label="作業フォルダ" hint="読み書きできます。空なら ~/karakuri-work の中に自動で作ります">
              <Input className="font-mono" value={s.workDir ?? ""} onChange={(e) => set({ workDir: e.target.value })} placeholder="自動" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="ほかに読み書きできるフォルダ" hint="1 行に 1 つ">
                <Textarea className="font-mono" rows={2} value={(s.writePaths ?? []).join("\n")} onChange={(e) => set({ writePaths: e.target.value.split("\n") })} />
              </Field>
              <Field label="読むだけのフォルダ" hint="1 行に 1 つ">
                <Textarea className="font-mono" rows={2} value={(s.readPaths ?? []).join("\n")} onChange={(e) => set({ readPaths: e.target.value.split("\n") })} />
              </Field>
            </div>
            {(s.writePaths ?? []).some((x) => x.trim()) && (
              <p className={caution}>書けるフォルダのスクリプトや設定は、Bot が書き換えられます。それを自分で動かすと、制限なしで動きます。ふだん使うフォルダではなく、複製を渡すと安全です。</p>
            )}
          </Group>

          {runs && (
            <>
              <Group title="ネットワーク">
                <Checkbox label="コマンドからインターネットにつなぐ" checked={!!s.network} onChange={(network) => set({ network })} />
                <p className={s.network ? caution : "text-xs text-zinc-500"}>
                  {s.network ? "読めるファイルと渡した秘密は、どこへでも送れるようになります。この Mac の中と LAN にはつながりません。" : "オフでも、Web 検索やページの読み取りの道具は使えます。"}
                </p>
              </Group>

              <Group title="環境変数" hint="名前は Bot に伝わります。秘密にすると値は暗号化して保存し、出力に出ても隠します。">
                {env.map((e, i) => (
                  <div key={i} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input className={cx(small, "!w-40 font-mono")} value={e.name} onChange={(ev) => set({ env: replace(env, i, { ...e, name: ev.target.value }) })} placeholder="GH_TOKEN" aria-label="環境変数の名前" />
                      <Input
                        className={cx(small, "!w-40 flex-1 font-mono")}
                        type={e.secret ? "password" : "text"}
                        autoComplete="off"
                        value={e.secret ? (secrets[e.name.trim()] ?? "") : (e.value ?? "")}
                        disabled={e.secret && !e.name.trim()}
                        onChange={(ev) => (e.secret ? onSecrets({ ...secrets, [e.name.trim()]: ev.target.value }) : set({ env: replace(env, i, { ...e, value: ev.target.value }) }))}
                        placeholder={e.secret && saved.includes(e.name.trim()) ? "保存済み（変えるときだけ入力）" : "値"}
                        aria-label={`${e.name || "環境変数"} の値`}
                      />
                      <Checkbox label="秘密" checked={e.secret} onChange={(secret) => set({ env: replace(env, i, { name: e.name, secret }) })} />
                      <Remove label={`${e.name || "環境変数"} を外す`} onClick={() => set({ env: replace(env, i, undefined) })} />
                    </div>
                    {e.secret && !!secrets[e.name.trim()] && secrets[e.name.trim()]!.trim().length < MIN_SECRET_CHARS && <p className={caution}>{MIN_SECRET_CHARS} 文字より短いので、出力に出たときに隠せません</p>}
                  </div>
                ))}
                <Add onClick={() => set({ env: [...env, { name: "", secret: true }] })}>環境変数を追加</Add>
              </Group>

              <Group title="危険なコマンド" hint="「コマンドの実行」の扱いより厳しいときに効きます。「許可」にすると、それだけのコマンドは聞かずに実行します。">
                {DANGER_KINDS.map((k) => (
                  <div key={k} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="text-sm">
                      {DANGER_LABELS[k]}
                      <span className="block font-mono text-xs text-zinc-500">{DANGER_EXAMPLES[k]}</span>
                    </span>
                    <ActionSelect label={`${DANGER_LABELS[k]} の扱い`} value={s.danger?.[k] ?? "ask"} onChange={(a) => set({ danger: { ...s.danger, [k]: a } })} />
                  </div>
                ))}
              </Group>

              <Group title="コマンドごとの扱い" hint="先頭の語で決めます。「brew install」は「brew install jq」に当てはまり、「brew list」には当てはまりません。承認のカードで登録したものも、ここに出ます。">
                {commands.map((r, i) => (
                  <div key={i} className="space-y-1">
                    <div className="flex items-center gap-2">
                      {"prefix" in r ? (
                        <Input className={cx(small, "min-w-0 flex-1 font-mono")} value={r.prefix.join(" ")} onChange={(e) => set({ commands: replace(commands, i, { ...r, prefix: e.target.value.split(" ") }) })} placeholder="docker build" aria-label="コマンドの先頭" />
                      ) : (
                        <div className="min-w-0 flex-1 text-xs">
                          <code className="block max-h-24 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{r.exact}</code>
                          <span className="text-zinc-500 [overflow-wrap:anywhere]">まったく同じもの · {r.cwd}</span>
                        </div>
                      )}
                      <ActionSelect label="扱い" value={r.action} onChange={(action) => set({ commands: replace(commands, i, { ...r, action }) })} />
                      <Remove label="このコマンドを外す" onClick={() => set({ commands: replace(commands, i, undefined) })} />
                    </div>
                    {isOpenEnded(r) && <p className={caution}>中でどんなコマンドでも動かせるので、許可すると、ほかの決まりがほとんど効かなくなります</p>}
                  </div>
                ))}
                <Add onClick={() => set({ commands: [...commands, { prefix: [""], action: "ask" }] })}>コマンドを追加</Add>
              </Group>

              <Group title="聞かずに実行するもの" hint="読むだけのコマンドです。外すと「コマンドの実行」の扱いに従います。">
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {SAFE_COMMANDS.map((c) => (
                    <Checkbox key={c} label={<code className="text-xs">{c}</code>} checked={!disabled.includes(c)} onChange={(on) => set({ disabledSafe: on ? disabled.filter((x) => x !== c) : [...disabled, c] })} />
                  ))}
                </div>
              </Group>
            </>
          )}
        </div>
      )}
    </div>
  );
}
