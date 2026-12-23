import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { ACTION_LABEL, pluginToolGroups, withToolsBy } from "@karakuri/client";
import { api, type PluginInfoView, type ProviderConfig, type ToolPolicy } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Card, Checkbox, cx, Field, Select, Textarea } from "../components/ui";
import { PolicyEditor } from "./PolicyEditor";

/** プラグインが呼ぶ道具の権限と、自動判定。Bot の設定とは別に決める */
export function PluginTools({ p }: { p: PluginInfoView }) {
  const { toolProviders } = useApp();
  const [open, setOpen] = useState(false);
  if (!p.capabilities.includes("tools:call")) return null;
  const count = pluginToolGroups(toolProviders).reduce((n, g) => n + g.tools.length, 0);
  return (
    <div className="mt-3 border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
      <button type="button" className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight className={cx("size-3.5 transition-transform", open && "rotate-90")} /> 道具の権限（{count} 個）
      </button>
      {open && <PluginToolsForm p={p} />}
    </div>
  );
}

/** プラグインの画面に埋め込む、道具の設定一式。本体が描くので、プラグインは変えられない */
export function PluginToolAccess({ pluginId, tools }: { pluginId: string; tools?: string[] }) {
  const { plugins } = useApp();
  const p = plugins.plugins.find((x) => x.id === pluginId);
  if (!p?.capabilities.includes("tools:call")) return null;
  return (
    <Card className="space-y-3 p-4">
      <h3 className="text-sm font-semibold">道具の権限と承認</h3>
      <ToolsByProviders p={p} />
      <AllowedBots p={p} />
      <div className="border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
        <PluginToolsForm p={p} only={tools} />
      </div>
    </Card>
  );
}

/** どのプロバイダーのモデルで、Bot の道具の代わりにこのプラグインの道具を使うか */
function ToolsByProviders({ p }: { p: PluginInfoView }) {
  const { providers, reloadConfig, report } = useApp();
  const [busy, setBusy] = useState(false);
  const toggle = async (x: ProviderConfig, on: boolean) => {
    setBusy(true);
    try {
      await api.updateProvider(x.id, withToolsBy(x, on ? p.id : undefined));
      await reloadConfig();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">道具をこのプラグインに任せるプロバイダー</p>
      <p className="mt-0.5 text-xs text-zinc-500">選んだプロバイダーのモデルを使う Bot では、Bot の編集画面で道具を選べなくなり、ここの設定だけが効きます。</p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
        {providers.map((x) => (
          <Checkbox key={x.id} label={x.id} checked={x.toolsBy === p.id} disabled={busy} onChange={(v) => void toggle(x, v)} />
        ))}
      </div>
    </div>
  );
}

function PluginToolsForm({ p, only }: { p: PluginInfoView; /** 権限を出す道具。なければ全部 */ only?: string[] }) {
  const { toolProviders, settings, models, reloadConfig, toast, report } = useApp();
  // 触ったものだけを持ち、保存のときに今の設定へ重ねる（開いている間に「今後も許可」で足されたものを消さない）
  const [changed, setChanged] = useState<Record<string, ToolPolicy | undefined>>({});
  const [judge, setJudge] = useState(p.toolJudge ?? {});
  const [busy, setBusy] = useState(false);
  const groups = pluginToolGroups(toolProviders)
    .map((g) => ({ ...g, tools: only ? g.tools.filter((x) => only.includes(x.callName)) : g.tools }))
    .filter((g) => g.tools.length > 0);
  const policyOf = (name: string) => (name in changed ? changed[name] : p.toolPolicies?.[name]);
  const common = settings.approvalJudge;
  const modelId = judge.modelId ?? common?.modelId;
  const lost = !!modelId && !models.some((m) => m.id === modelId);
  const guide = judge.guide?.trim();
  const dirty = Object.keys(changed).length > 0 || judge.modelId !== p.toolJudge?.modelId || (guide ?? "") !== (p.toolJudge?.guide ?? "");

  const save = async () => {
    setBusy(true);
    try {
      const next = Object.fromEntries(Object.entries({ ...p.toolPolicies, ...changed }).filter((e): e is [string, ToolPolicy] => !!e[1]));
      await api.updatePluginConfig(p.id, { toolPolicies: next, toolJudge: { ...(judge.modelId ? { modelId: judge.modelId } : {}), ...(guide ? { guide } : {}) } });
      await reloadConfig();
      setChanged({});
      toast("保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-4">
      <p className="text-xs text-zinc-500">このプラグインが道具を呼んだときの扱いです。決めていない道具は、毎回承認が要ります。設定の「道具」で禁止したものは、ここで許可しても使えません。</p>
      {!groups.length && <p className="text-sm text-zinc-500">オンにした道具がまだありません。</p>}
      {groups.map(({ provider, tools }) => (
        <div key={provider.id}>
          <p className="text-[13px] font-medium">{provider.name}</p>
          <ul className="mt-1.5 space-y-2.5">
            {tools.map((t) => (
              <li key={t.callName}>
                <p className="text-sm">{t.label ?? t.name}</p>
                <p className="mb-1 line-clamp-2 text-xs text-zinc-500">{t.description}</p>
                <PolicyEditor
                  tool={t}
                  value={policyOf(t.callName)}
                  inherit={`決めない（${ACTION_LABEL.ask}）`}
                  locked={provider.policies?.[t.name]?.action === "deny" && !provider.policies[t.name]!.rules.length ? "設定の「道具」で禁止しています" : undefined}
                  onChange={(v) => setChanged({ ...changed, [t.callName]: v })}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <Field label="自動判定に使うモデル" hint={modelId ? "道具の引数と、話している会話のユーザーの直近の発言が、このモデルの提供元に送られます" : "決めるまで、「自動」の道具は毎回承認が要ります"}>
        <Select value={judge.modelId ?? ""} onChange={(e) => setJudge({ ...judge, modelId: e.target.value || undefined })}>
          <option value="">共通に合わせる（{common?.modelId ?? "決まっていません"}）</option>
          {judge.modelId && lost && <option value={judge.modelId}>{judge.modelId}（削除済み）</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </Select>
      </Field>
      {lost && <p className="text-xs text-red-600 dark:text-red-400">判定に使うモデルは削除されています。選び直すまで、「自動」の道具は毎回承認が要ります。</p>}
      <Field label="判断の目安（任意）" hint="設定の「道具」にある共通の目安に足します">
        <Textarea rows={3} maxLength={4000} value={judge.guide ?? ""} onChange={(e) => setJudge({ ...judge, guide: e.target.value })} placeholder="読み取りは自由。送信や削除は承認に回す" />
      </Field>
      <div className="flex justify-end">
        <Button variant="primary" size="sm" loading={busy} disabled={!dirty} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}

const BOT_SCOPED_CAPS = ["bots:read", "bots:channel", "bots:post", "tools:call"];

export function AllowedBots({ p }: { p: PluginInfoView }) {
  const { bots, reloadConfig, report } = useApp();
  const [busy, setBusy] = useState(false);
  if (!p.capabilities.some((c) => BOT_SCOPED_CAPS.includes(c))) return null;
  const allowed = new Set(p.allowedBots ?? []);
  const toggle = async (id: string, on: boolean) => {
    const next = new Set(allowed);
    if (on) next.add(id);
    else next.delete(id);
    setBusy(true);
    try {
      await api.updatePluginConfig(p.id, { allowedBots: [...next] });
      await reloadConfig();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">使ってよい Bot</p>
      <p className="mt-0.5 text-xs text-zinc-500">読み書きや、承認のカードを出す先を、選んだ Bot の会話だけにします。変えるとプラグインを読み込み直します。</p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
        {bots.map((b) => (
          <Checkbox key={b.id} label={b.name} checked={allowed.has(b.id)} disabled={busy} onChange={(v) => void toggle(b.id, v)} />
        ))}
        {!bots.length && <span className="text-xs text-zinc-500">Bot がありません</span>}
      </div>
    </div>
  );
}
