import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ToolBinding, ToolPolicy, ToolProviderView } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { describeAction } from "@karakuri/client";
import { CommandSettingsEditor } from "./CommandSettings";
import { PolicyEditor } from "./PolicyEditor";
import { Checkbox, cx } from "../components/ui";

/** Bot が使う道具を 1 つずつ選ぶ */
export function ToolPicker({
  value,
  onChange,
  agentId,
  secrets,
  onSecrets,
}: {
  value: ToolBinding[];
  onChange(v: ToolBinding[]): void;
  /** まだ作っていなければ undefined */
  agentId?: string;
  /** 入力した秘密の値。保存するまで送らない */
  secrets: Record<string, string>;
  onSecrets(v: Record<string, string>): void;
}) {
  const { toolProviders } = useApp();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const chosen = (id: string) => value.find((b) => b.providerId === id)?.include ?? [];
  const policiesOf = (id: string) => value.find((b) => b.providerId === id)?.policies ?? {};
  const set = (id: string, include: string[]) => {
    const rest = value.filter((b) => b.providerId !== id);
    const kept = Object.entries(policiesOf(id)).filter(([n]) => include.includes(n));
    onChange(include.length ? [...rest, { ...value.find((b) => b.providerId === id), providerId: id, include, policies: Object.fromEntries(kept) }] : rest);
  };
  const setPolicy = (id: string, name: string, p?: ToolPolicy) => {
    const { [name]: _old, ...others } = policiesOf(id);
    onChange(value.map((b) => (b.providerId === id ? { ...b, policies: p ? { ...others, [name]: p } : others } : b)));
  };
  const shown = (p: ToolProviderView) => p.tools.filter((t) => !p.expose || p.expose.includes(t.name));
  const usable = toolProviders.filter((p) => p.enabled).flatMap((p) => shown(p).filter((t) => chosen(p.id).includes(t.name)));

  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">道具</h3>
        {usable.length > 0 && (
          <span className="text-xs text-zinc-500">
            {usable.length} 個 · 説明に約 {usable.reduce((n, t) => n + t.tokens, 0).toLocaleString()} トークン
          </span>
        )}
      </div>
      {toolProviders.length === 0 && (
        <div className="rounded-lg border border-dashed border-zinc-300 px-3 py-2.5 text-sm text-zinc-500 dark:border-zinc-700">
          まだ登録されていません。
          <button type="button" className="text-blue-600 hover:underline dark:text-blue-400" onClick={() => navigate("/settings/tools")}>
            設定の「道具」
          </button>
          から追加できます。
        </div>
      )}
      {toolProviders.map((p) => {
        const sel = chosen(p.id);
        const names = shown(p).map((t) => t.name);
        const missing = sel.filter((n) => !names.includes(n));
        const isOpen = open[p.id] ?? sel.length > 0;
        const all = names.every((n) => sel.includes(n));
        return (
          <div key={p.id} className="rounded-lg border border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-2 px-3 py-2 text-sm">
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen({ ...open, [p.id]: !isOpen })} aria-expanded={isOpen}>
                <ChevronRight className={cx("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} />
                <span className="truncate font-medium">{p.name}</span>
                <span className="shrink-0 text-xs text-zinc-500">
                  {sel.length}/{names.length}
                </span>
                {!p.enabled && <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">無効になっています</span>}
                {p.login && p.login.state !== "ok" && <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">ログインが必要</span>}
              </button>
              {isOpen && names.length > 0 && (
                <button type="button" className="shrink-0 text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => set(p.id, all ? missing : [...missing, ...names])}>
                  {all ? "すべて外す" : "すべて選ぶ"}
                </button>
              )}
            </div>
            {isOpen && (
              <ul className="space-y-2 border-t border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
                {names.length === 0 && !missing.length && <li className="text-sm text-zinc-500">{p.tools.length ? "見せる道具がありません。設定の「道具」で選んでください。" : "道具がありません。設定の「道具」で更新してください。"}</li>}
                {shown(p).map((t) => (
                  <li key={t.name}>
                    <Checkbox label={t.label ?? t.name} checked={sel.includes(t.name)} onChange={(on) => set(p.id, on ? [...sel, t.name] : sel.filter((n) => n !== t.name))} />
                    <p className="line-clamp-2 pl-6 text-xs text-zinc-500">{t.description}</p>
                    {sel.includes(t.name) && (
                      <div className="mt-1.5 pl-6">
                        <PolicyEditor
                          tool={t}
                          value={policiesOf(p.id)[t.name]}
                          inherit={`共通に合わせる（${describeAction(p.policies?.[t.name], t.defaultAction)}）`}
                          locked={p.policies?.[t.name]?.action === "deny" && !p.policies[t.name]!.rules.length ? "設定の「道具」で、すべての Bot に禁止しています" : undefined}
                          onChange={(v) => setPolicy(p.id, t.name, v)}
                        />
                      </div>
                    )}
                  </li>
                ))}
                {missing.map((n) => (
                  <li key={n}>
                    <Checkbox label={n} checked onChange={() => set(p.id, sel.filter((x) => x !== n))} />
                    <p className="pl-6 text-xs text-amber-700 dark:text-amber-400">{p.tools.some((t) => t.name === n) ? "設定の「道具」で、Bot に見せないことにしています" : "見つかりません"}。今は使われません</p>
                  </li>
                ))}
              </ul>
            )}
            {isOpen && p.kind === "command" && sel.length > 0 && (
              <CommandSettingsEditor
                value={value.find((b) => b.providerId === p.id)?.settings ?? {}}
                onChange={(settings) => onChange(value.map((b) => (b.providerId === p.id ? { ...b, settings } : b)))}
                agentId={agentId}
                secrets={secrets}
                onSecrets={onSecrets}
                tools={sel}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}
