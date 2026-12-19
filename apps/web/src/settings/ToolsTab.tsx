import { useEffect, useState } from "react";
import { ChevronRight, LogIn, LogOut, Pencil, Plus, Puzzle, RefreshCw, Trash2 } from "lucide-react";
import { api, type ToolAction, type ToolKind, type ToolPolicy, type ToolProviderView } from "../lib/api";
import { ACTION_LABEL, cleanPolicies, describeAction } from "@karakuri/client";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { JudgeCard } from "./JudgeCard";
import { PolicyEditor } from "./PolicyEditor";
import { ServerExtras } from "./ServerExtras";
import { Badge, Button, Card, Checkbox, cx, EmptyState, Field, Input, ListInput, Modal, Select, Textarea, withoutBlankLines } from "../components/ui";

const LOGIN_FAILED: Record<string, string> = {
  denied: "許可されなかったので、ログインしていません",
  expired: "時間が空きすぎました。もう一度ログインしてください",
  failed: "ログインできませんでした。もう一度ログインしてください",
};

/** 相手の画面へ移る。許可すると、この画面に戻ってくる */
const goToLogin = async (id: string) => location.assign((await api.startToolLogin(id)).url);

export function ToolsTab() {
  const { toolProviders, plugins, settings, reloadConfig, toast, report } = useApp();
  const [kinds, setKinds] = useState<ToolKind[]>([]);
  const [editing, setEditing] = useState<ToolProviderView | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // 選択肢はサーバー側のファイルで変わるので、開くたびに読む
  useEffect(() => {
    if (editing !== null && !kinds.length) return;
    api.toolKinds().then(setKinds, report);
  }, [report, editing]);

  // ログインから戻ってきた
  useEffect(() => {
    const result = new URLSearchParams(location.search).get("login");
    if (!result) return;
    navigate("/settings/tools", { replace: true });
    if (result === "ok") toast("ログインしました", "success");
    else toast(LOGIN_FAILED[result] ?? LOGIN_FAILED.failed!, "error");
  }, [toast]);

  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
      await reloadConfig();
    } catch (e) {
      report(e);
    } finally {
      setBusy(null);
    }
  };
  const addable = kinds.filter((k) => k.multiple || !toolProviders.some((p) => p.kind === k.kind));

  return (
    <div className="space-y-4">
      {addable.length > 0 ? (
        <div className="flex justify-end">
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
            道具を追加
          </Button>
        </div>
      ) : (
        kinds.length > 0 && <p className="text-sm text-zinc-500">今のバージョンで追加できる道具は、ほかにありません。</p>
      )}
      {toolProviders.length === 0 && <EmptyState title="道具がありません">追加すると、Bot の編集画面で使う道具を選べるようになります。</EmptyState>}
      {toolProviders.map((p) => {
        const pluginOwner = plugins.plugins.find((pl) => pl.settings && pl.registered.toolDrivers.includes(p.kind));
        return (
        <Card key={p.id} className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{p.name}</span>
                {p.system ? <Badge tone="blue">システム</Badge> : <Badge>{kinds.find((k) => k.kind === p.kind)?.label ?? p.kind}</Badge>}
                {!p.enabled && <Badge tone="amber">無効</Badge>}
                {p.login && (p.login.state === "ok" ? <Badge tone="green">ログイン済み</Badge> : <Badge tone="amber">ログインが必要</Badge>)}
                {!needsLogin(p) && (p.check?.error ? <Badge tone="red">エラー</Badge> : p.check && <Badge tone="green">確認済み</Badge>)}
                {!!p.changedTools?.length && <Badge tone="amber">変更あり</Badge>}
              </div>
              <div className="mt-1 font-mono text-xs text-zinc-500">{p.id}</div>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {needsLogin(p) ? (
                <Button size="sm" variant="primary" icon={<LogIn className="size-3.5" />} loading={busy === p.id} onClick={() => void run(p.id, () => goToLogin(p.id))}>
                  ログイン
                </Button>
              ) : (
                p.login && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<LogOut className="size-3.5" />}
                    disabled={busy === p.id}
                    onClick={() => confirm(`「${p.name}」からログアウトしますか？\nBot は、ログインし直すまで使えなくなります。`) && void run(p.id, () => api.toolLogout(p.id))}
                  >
                    ログアウト
                  </Button>
                )
              )}
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy === p.id} onClick={() => void run(p.id, () => api.refreshTools(p.id))}>
                更新
              </Button>
              {pluginOwner && (
                <Button size="sm" variant="ghost" icon={<Puzzle className="size-3.5" />} onClick={() => navigate("/settings/plugins")}>
                  プラグイン設定
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy === p.id} onClick={() => void run(p.id, () => api.updateToolProvider(p.id, { enabled: !p.enabled }))}>
                {p.enabled ? "無効にする" : "有効にする"}
              </Button>
              <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(p)} aria-label="編集" />
              {!p.system && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="size-3.5" />}
                  aria-label="削除"
                  disabled={busy === p.id}
                  onClick={() => confirm(`「${p.name}」を削除しますか？\n保存した秘密の値も消えます。`) && void run(p.id, () => api.deleteToolProvider(p.id))}
                />
              )}
            </div>
          </div>
          {!!p.changedTools?.length && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">サーバー側で変わった道具が {p.changedTools.length} 個あります。「更新」を押すまで、Bot には前の説明のまま渡します。</p>}
          {!needsLogin(p) && p.check?.error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 [overflow-wrap:anywhere] dark:bg-red-950/50 dark:text-red-300">{p.check.error}</p>}
          <button className="mt-3 inline-flex items-center gap-1 text-[13px] text-zinc-600 dark:text-zinc-400" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
            <ChevronRight className={cx("size-3.5 transition-transform", open === p.id && "rotate-90")} /> 道具 {p.expose ? `${p.tools.filter((t) => p.expose!.includes(t.name)).length} / ${p.tools.length}` : p.tools.length} 個
          </button>
          {open === p.id && (
            <CommonPolicies key={JSON.stringify([p.policies ?? {}, p.expose ?? null])} provider={p} />
          )}
          {open === p.id && p.prompts && (
            <Field className="mt-3" label="AI モデルの利用" hint="道具の途中で、サーバーが Bot の AI モデルを使いたいと言ってきたとき。会話の内容は渡しません">
              <Select className="max-w-xs" value={p.sampling ?? "ask"} disabled={busy === p.id} onChange={(e) => void run(p.id, () => api.updateToolProvider(p.id, { sampling: e.target.value as NonNullable<ToolProviderView["sampling"]> }))}>
                <option value="ask">毎回たずねる（送る文章を見て決める）</option>
                <option value="allow">たずねずに使わせる</option>
                <option value="deny">使わせない</option>
              </Select>
            </Field>
          )}
          <ServerExtras provider={p} />
        </Card>
        );
      })}
      <JudgeCard key={JSON.stringify(settings.approvalJudge ?? {})} />
      {editing && <ProviderForm kinds={editing === "new" ? addable : kinds} initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const needsLogin = (p: ToolProviderView) => !!p.login && p.login.state !== "ok";

/** 道具の一覧と、すべての Bot に共通の扱い */
function CommonPolicies({ provider: p }: { provider: ToolProviderView }) {
  const { reloadConfig, toast, report } = useApp();
  const [policies, setPolicies] = useState<Record<string, ToolPolicy>>(p.policies ?? {});
  const [busy, setBusy] = useState(false);
  const names = p.tools.map((t) => t.name);
  const [exposed, setExposed] = useState<string[]>(p.expose ?? names);
  const exposeChanged = names.some((n) => exposed.includes(n) !== (p.expose ?? names).includes(n));
  const dirty = exposeChanged || JSON.stringify(policies) !== JSON.stringify(p.policies ?? {});
  const all = names.every((n) => exposed.includes(n));
  const set = (name: string, v?: ToolPolicy) => {
    const { [name]: _old, ...rest } = policies;
    setPolicies(v ? { ...rest, [name]: v } : rest);
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.updateToolProvider(p.id, { policies: cleanPolicies(policies), ...(exposeChanged ? { expose: all ? null : exposed } : {}) });
      await reloadConfig();
      toast("保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-3">
      {names.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
          <span>
            チェックした {names.filter((n) => exposed.includes(n)).length} 個を、Bot の編集画面で選べます（Bot が全部使うと、説明に約 {p.tools.reduce((n, t) => n + (exposed.includes(t.name) ? t.tokens : 0), 0).toLocaleString()} トークン）
          </span>
          <button type="button" className="text-blue-600 hover:underline dark:text-blue-400" onClick={() => setExposed(all ? [] : [...new Set([...exposed, ...names])])}>
            {all ? "すべて外す" : "すべて選ぶ"}
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-zinc-500">使う前の扱い（すべての Bot に共通）。「禁止」は、Bot ごとの設定では外せません。</p>
        {p.tools.length > 1 && (
          <Select
            className="!h-8 !w-auto !text-[13px]"
            aria-label="まとめて変える"
            value=""
            onChange={(e) => {
              const action = e.target.value as ToolAction;
              setPolicies({ ...policies, ...Object.fromEntries(p.tools.map((t) => [t.name, { action, rules: policies[t.name]?.rules ?? [] }])) });
            }}
          >
            <option value="" disabled>
              まとめて変える…
            </option>
            {Object.entries(ACTION_LABEL).map(([a, label]) => (
              <option key={a} value={a}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </div>
      <ul className="space-y-3">
        {p.tools.map((t) => (
          <li key={t.name} className="space-y-1.5 text-sm">
            <div>
              <Checkbox label={<span className="font-medium">{t.label ?? t.name}</span>} checked={exposed.includes(t.name)} onChange={(on) => setExposed(on ? [...exposed, t.name] : exposed.filter((n) => n !== t.name))} />{" "}
              <span className="font-mono text-xs text-zinc-500">{t.callName}</span> {p.changedTools?.includes(t.name) && <Badge tone="amber">変更あり</Badge>}
              <p className="text-xs text-zinc-500">{t.description}</p>
            </div>
            {exposed.includes(t.name) && <PolicyEditor tool={t} value={policies[t.name]} inherit={`既定（${describeAction(undefined, t.defaultAction)}）`} onChange={(v) => set(t.name, v)} />}
          </li>
        ))}
      </ul>
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            onClick={() => {
              setPolicies(p.policies ?? {});
              setExposed(p.expose ?? names);
            }}
          >
            元に戻す
          </Button>
          <Button size="sm" variant="primary" loading={busy} onClick={() => void save()}>
            保存
          </Button>
        </div>
      )}
    </div>
  );
}

function ProviderForm({ kinds, initial, onClose }: { kinds: ToolKind[]; initial?: ToolProviderView; onClose(): void }) {
  const { toolProviders, reloadConfig, toast, report } = useApp();
  const [kindId, setKindId] = useState(initial?.kind ?? kinds[0]?.kind ?? "");
  const kind = kinds.find((k) => k.kind === kindId);
  const [id, setId] = useState("");
  const [name, setName] = useState(initial?.name ?? "");
  const [config, setConfig] = useState<Record<string, unknown>>(initial?.config ?? {});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const newId = kind?.multiple ? id.trim() : kindId;
  const fields = kind?.fields.filter((f) => !f.when || [f.when.value].flat().includes(String(config[f.when.field]))) ?? [];
  const missing = fields.some((f) => {
    if (!f.required || f.type === "boolean") return false;
    if (f.type === "secret") return !secrets[f.name] && !initial?.secrets.includes(f.name);
    if (f.type === "list") return !Array.isArray(config[f.name]) || !(config[f.name] as string[]).some((x) => x.trim());
    return config[f.name] === undefined || config[f.name] === "";
  });

  /** 接続先かログインのしかたを変えると、ログインし直しになる */
  const willLogin = config.auth === "oauth" && (!initial || (!!initial.login && needsLogin(initial)) || JSON.stringify(config) !== JSON.stringify(initial.config));

  const submit = async () => {
    setBusy(true);
    let created = false;
    try {
      const label = name.trim() || kind!.label;
      const target = initial?.id ?? newId;
      const body = withoutBlankLines(kind!.fields, config);
      const saved = initial ? await api.updateToolProvider(target, { name: label, config: body }) : await api.createToolProvider({ id: target, kind: kindId, name: label, config: body });
      created = !initial;
      for (const [k, v] of Object.entries(secrets)) if (v) await api.setToolSecret(target, k, v);
      if (needsLogin(saved)) return await goToLogin(target);
      const r = await api.refreshTools(target);
      if (r.check?.error) toast(`保存しましたが、道具の一覧を取得できませんでした: ${r.check.error}`, "error");
      else toast("保存しました", "success");
      onClose();
    } catch (e) {
      report(e);
      if (created) onClose(); // 登録は済んでいるので、続きは編集画面から
    } finally {
      setBusy(false);
      await reloadConfig().catch(report);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? `${initial.name} を編集` : "道具を追加"}
      footer={
        <>
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!kind || missing || (!initial && (!newId || toolProviders.some((p) => p.id === newId)))} onClick={() => void submit()}>
            {willLogin ? "保存してログイン" : "保存"}
          </Button>
        </>
      }
    >
      {!initial && (
        <Field label="種類" hint={kind?.description}>
          <Select value={kindId} onChange={(e) => setKindId(e.target.value)}>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="名前">
        <Input maxLength={50} value={name} onChange={(e) => setName(e.target.value)} placeholder={kind?.label} />
      </Field>
      {!initial && kind?.multiple && (
        <Field label="ID" hint={toolProviders.some((p) => p.id === newId) ? "この ID はもう使われています" : "英小文字・数字・- の 24 文字まで。道具の名前の先頭に付きます。作成後は変更できません"}>
          <Input value={id} onChange={(e) => setId(e.target.value)} className="font-mono" />
        </Field>
      )}
      {fields.map((f) =>
        f.type === "boolean" ? (
          <Checkbox key={f.name} label={f.label} checked={config[f.name] === true} onChange={(v) => setConfig({ ...config, [f.name]: v })} />
        ) : f.type === "select" ? (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <Select value={String(config[f.name] ?? "")} onChange={(e) => setConfig({ ...config, [f.name]: e.target.value })}>
              <option value="" disabled>
                選んでください
              </option>
              {f.options?.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : f.type === "secret" ? (
          <Field key={f.name} label={f.label} hint={initial?.secrets.includes(f.name) ? "保存済み。変えるときだけ入力してください" : (f.hint ?? "保存時に暗号化されます")}>
            {f.multiline ? (
              <Textarea rows={3} spellCheck={false} autoComplete="off" className="font-mono" value={secrets[f.name] ?? ""} onChange={(e) => setSecrets({ ...secrets, [f.name]: e.target.value })} />
            ) : (
              <Input type="password" autoComplete="off" value={secrets[f.name] ?? ""} onChange={(e) => setSecrets({ ...secrets, [f.name]: e.target.value })} />
            )}
          </Field>
        ) : f.type === "list" ? (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <ListInput value={config[f.name]} onChange={(v) => setConfig({ ...config, [f.name]: v })} />
          </Field>
        ) : (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <Input
              type={f.type}
              value={String(config[f.name] ?? "")}
              onChange={(e) => {
                const { [f.name]: _old, ...rest } = config;
                const v = e.target.value;
                setConfig(v === "" ? rest : { ...rest, [f.name]: f.type === "number" ? Number(v) : v });
              }}
            />
          </Field>
        ),
      )}
    </Modal>
  );
}
