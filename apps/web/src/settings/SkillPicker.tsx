import { useState } from "react";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Checkbox, Input } from "../components/ui";

/** 絞り込みの欄を出す数 */
const MANY = 8;

/** Bot に持たせるスキルを 1 つずつ選ぶ */
export function SkillPicker({ value, onChange, canRun }: { value: string[]; onChange(v: string[]): void; /** コマンド実行を選んでいるか */ canRun: boolean }) {
  const { skills } = useApp();
  const [query, setQuery] = useState("");
  // チェックするたびに並びが動かないよう、開いたときに選んでいたものだけを上に出す
  const [first] = useState(value);
  const [missing] = useState(() => value.filter((n) => !skills.some((s) => s.name === n)));
  const chosen = skills.filter((s) => value.includes(s.name) && !s.error);
  const q = query.trim().toLowerCase();
  const shown = skills
    .filter((s) => !q || `${s.name} ${s.description}`.toLowerCase().includes(q))
    .sort((a, b) => Number(first.includes(b.name)) - Number(first.includes(a.name)));
  const set = (name: string, on: boolean) => onChange(on ? [...value, name] : value.filter((n) => n !== name));

  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">スキル</h3>
        {chosen.length > 0 && (
          <span className="text-xs text-zinc-500">
            {chosen.length} 個 · 説明に約 {chosen.reduce((n, s) => n + s.tokens, 0).toLocaleString()} トークン
          </span>
        )}
      </div>
      {skills.length === 0 && !missing.length ? (
        <div className="rounded-lg border border-dashed border-zinc-300 px-3 py-2.5 text-sm text-zinc-500 dark:border-zinc-700">
          まだありません。
          <button type="button" className="text-blue-600 hover:underline dark:text-blue-400" onClick={() => navigate("/settings/skills")}>
            設定の「スキル」
          </button>
          から追加できます。
        </div>
      ) : (
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
          {skills.length >= MANY && (
            <div className="border-b border-zinc-200 p-2 dark:border-zinc-800">
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="名前や説明で絞り込む" aria-label="スキルを絞り込む" />
            </div>
          )}
          <ul className="max-h-72 space-y-2 overflow-y-auto px-3 py-2.5">
            {missing.map((n) => (
              <li key={`missing-${n}`}>
                <Checkbox label={n} checked={value.includes(n)} onChange={(on) => set(n, on)} />
                <p className="pl-6 text-xs text-amber-700 dark:text-amber-400">見つかりません</p>
              </li>
            ))}
            {shown.map((s, i) => (
              <li key={`${s.name}-${i}`}>
                <Checkbox label={s.name} checked={value.includes(s.name)} disabled={!!s.error && !value.includes(s.name)} onChange={(on) => set(s.name, on)} />
                {s.error ? <p className="pl-6 text-xs text-amber-700 [overflow-wrap:anywhere] dark:text-amber-400">使えません：{s.error}</p> : <p className="line-clamp-2 pl-6 text-xs text-zinc-500">{s.description}</p>}
                {s.scripts && !canRun && value.includes(s.name) && <p className="pl-6 text-xs text-amber-700 dark:text-amber-400">「コマンドの実行」を選んでいないので、付属のスクリプトは動きません</p>}
              </li>
            ))}
            {shown.length === 0 && q && <li className="text-sm text-zinc-500">当てはまるものがありません</li>}
          </ul>
        </div>
      )}
    </section>
  );
}
