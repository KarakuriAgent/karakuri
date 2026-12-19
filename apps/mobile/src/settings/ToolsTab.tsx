// Web の settings/ToolsTab.tsx を移したもの
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { ChevronRight, LogIn, LogOut, Pencil, Plus, Puzzle, RefreshCw, Trash2 } from "lucide-react-native";
import { ACTION_LABEL, cleanPolicies, describeAction, toolLoginMessage, toolLoginOutcome, type ToolAction, type ToolKind, type ToolPolicy, type ToolProviderView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { JudgeCard } from "./JudgeCard";
import { PolicyEditor } from "./PolicyEditor";
import { ServerExtras } from "./ServerExtras";
import { Badge, Button, Card, Checkbox, confirmAsk, EmptyState, Field, Hint, Input, ListInput, Modal, mono, Select, Textarea, withoutBlankLines } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useOpenSettings } from "./nav";

type Api = ReturnType<typeof useClient>["api"];

/** ログインの結果をアプリで受ける戻り先（サーバーの APP_TOOL_LOGIN_RETURN と同じ） */
const RETURN = "app.karakuri.mobile:/tools-login";

/** 相手の画面をブラウザで開く。許可すると、サーバーが結果（?login=）を付けてアプリに戻す。途中で閉じたら undefined */
const goToLogin = async (api: Api, id: string): Promise<string | undefined> => {
  const r = await WebBrowser.openAuthSessionAsync((await api.startToolLogin(id, "app")).url, RETURN);
  if (r.type !== "success") return undefined;
  return new URL(r.url.replace(/^[^?]*/, "https://x/")).searchParams.get("login") ?? "failed";
};

function ErrorNote({ children }: { children: string }) {
  const t = useTheme();
  return <Text style={{ borderRadius: 8, overflow: "hidden", backgroundColor: t.tones.red.bg, color: t.tones.red.fg, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, lineHeight: 20 }}>{children}</Text>;
}

export function ToolsTab() {
  const openSettings = useOpenSettings();
  const { api } = useClient();
  const { toolProviders, plugins, settings, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [kinds, setKinds] = useState<ToolKind[]>([]);
  const [editing, setEditing] = useState<ToolProviderView | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // 選択肢はサーバー側のファイルで変わるので、開くたびに読む
  useEffect(() => {
    if (editing !== null && !kinds.length) return;
    api.toolKinds().then(setKinds, report);
  }, [report, editing, api]);

  const login = async (id: string) => {
    const result = await goToLogin(api, id);
    if (result) {
      const { text, kind } = toolLoginMessage(result);
      toast(text, kind);
    } else {
      // 閉じたとき。ほかの画面で済ませたかもしれないので、状態だけ見る
      const after = (await api.toolProviders()).find((p) => p.id === id);
      if (toolLoginOutcome(after) === "ok") toast("ログインしました", "success");
    }
    await reloadConfig();
  };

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
    <View style={{ gap: 16 }}>
      {addable.length > 0 ? (
        <View style={{ alignItems: "flex-end" }}>
          <Button variant="primary" icon={Plus} onPress={() => setEditing("new")}>
            道具を追加
          </Button>
        </View>
      ) : (
        kinds.length > 0 && <Hint>今のバージョンで追加できる道具は、ほかにありません。</Hint>
      )}
      {toolProviders.length === 0 && <EmptyState title="道具がありません">追加すると、Bot の編集画面で使う道具を選べるようになります。</EmptyState>}
      {toolProviders.map((p) => {
        const pluginOwner = plugins.plugins.find((pl) => pl.settings && pl.registered.toolDrivers.includes(p.kind));
        return (
          <Card key={p.id} padding={16} style={{ gap: 12 }}>
            <View style={{ gap: 12 }}>
              <View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                  <Text style={{ fontSize: 16, lineHeight: 24, fontWeight: "500", color: t.text }}>{p.name}</Text>
                  {p.system ? <Badge tone="blue">システム</Badge> : <Badge>{kinds.find((k) => k.kind === p.kind)?.label ?? p.kind}</Badge>}
                  {!p.enabled && <Badge tone="amber">無効</Badge>}
                  {p.login && (p.login.state === "ok" ? <Badge tone="green">ログイン済み</Badge> : <Badge tone="amber">ログインが必要</Badge>)}
                  {!needsLogin(p) && (p.check?.error ? <Badge tone="red">エラー</Badge> : p.check && <Badge tone="green">確認済み</Badge>)}
                  {!!p.changedTools?.length && <Badge tone="amber">変更あり</Badge>}
                </View>
                <Text style={{ marginTop: 4, fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>{p.id}</Text>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                {needsLogin(p) ? (
                  <Button size="sm" variant="primary" icon={LogIn} loading={busy === p.id} onPress={() => void run(p.id, () => login(p.id))}>
                    ログイン
                  </Button>
                ) : (
                  p.login && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={LogOut}
                      disabled={busy === p.id}
                      onPress={async () => {
                        if (await confirmAsk(`「${p.name}」からログアウトしますか？\nBot は、ログインし直すまで使えなくなります。`, { ok: "ログアウト", destructive: true })) void run(p.id, () => api.toolLogout(p.id));
                      }}
                    >
                      ログアウト
                    </Button>
                  )
                )}
                <Button size="sm" icon={RefreshCw} loading={busy === p.id} onPress={() => void run(p.id, () => api.refreshTools(p.id))}>
                  更新
                </Button>
                {pluginOwner && (
                  <Button size="sm" variant="ghost" icon={Puzzle} onPress={() => openSettings("/settings/plugins")}>
                    プラグイン設定
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={busy === p.id} onPress={() => void run(p.id, () => api.updateToolProvider(p.id, { enabled: !p.enabled }))}>
                  {p.enabled ? "無効にする" : "有効にする"}
                </Button>
                <Button size="sm" variant="ghost" icon={Pencil} onPress={() => setEditing(p)} accessibilityLabel="編集" />
                {!p.system && (
                  <Button
                    size="sm"
                    variant="danger"
                    icon={Trash2}
                    accessibilityLabel="削除"
                    disabled={busy === p.id}
                    onPress={async () => {
                      if (await confirmAsk(`「${p.name}」を削除しますか？\n保存した秘密の値も消えます。`, { ok: "削除", destructive: true })) void run(p.id, () => api.deleteToolProvider(p.id));
                    }}
                  />
                )}
              </View>
            </View>
            {!!p.changedTools?.length && (
              <Text style={{ fontSize: 12, lineHeight: 16, color: t.tones.amber.fg }}>
                サーバー側で変わった道具が {p.changedTools.length} 個あります。「更新」を押すまで、Bot には前の説明のまま渡します。
              </Text>
            )}
            {!needsLogin(p) && p.check?.error ? <ErrorNote>{p.check.error}</ErrorNote> : null}
            <Pressable onPress={() => setOpen(open === p.id ? null : p.id)} accessibilityState={{ expanded: open === p.id }} style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}>
              <ChevronRight size={14} color={t.muted} style={{ transform: [{ rotate: open === p.id ? "90deg" : "0deg" }] }} />
              <Text style={{ fontSize: 13, lineHeight: 19, color: t.muted }}>道具 {p.expose ? `${p.tools.filter((x) => p.expose!.includes(x.name)).length} / ${p.tools.length}` : p.tools.length} 個</Text>
            </Pressable>
            {open === p.id && <CommonPolicies key={JSON.stringify([p.policies ?? {}, p.expose ?? null])} provider={p} />}
            {open === p.id && p.prompts && (
              <Field label="AI モデルの利用" hint="道具の途中で、サーバーが Bot の AI モデルを使いたいと言ってきたとき。会話の内容は渡しません">
                <Select<NonNullable<ToolProviderView["sampling"]>>
                  title="AI モデルの利用"
                  value={p.sampling ?? "ask"}
                  disabled={busy === p.id}
                  options={[
                    { value: "ask", label: "毎回たずねる（送る文章を見て決める）" },
                    { value: "allow", label: "たずねずに使わせる" },
                    { value: "deny", label: "使わせない" },
                  ]}
                  onChange={(sampling) => void run(p.id, () => api.updateToolProvider(p.id, { sampling }))}
                />
              </Field>
            )}
            <ServerExtras provider={p} />
          </Card>
        );
      })}
      <JudgeCard key={JSON.stringify(settings.approvalJudge ?? {})} />
      {editing && <ProviderForm kinds={editing === "new" ? addable : kinds} initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onLogin={login} />}
    </View>
  );
}

const needsLogin = (p: ToolProviderView) => !!p.login && p.login.state !== "ok";

/** 道具の一覧と、すべての Bot に共通の扱い */
function CommonPolicies({ provider: p }: { provider: ToolProviderView }) {
  const { api } = useClient();
  const { reloadConfig, toast, report } = useApp();
  const th = useTheme();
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
    <View style={{ gap: 12 }}>
      {names.length > 0 && (
        <View style={{ gap: 4 }}>
          <Hint small>
            チェックした {names.filter((n) => exposed.includes(n)).length} 個を、Bot の編集画面で選べます（Bot が全部使うと、説明に約 {p.tools.reduce((n, t) => n + (exposed.includes(t.name) ? t.tokens : 0), 0).toLocaleString()} トークン）
          </Hint>
          <Pressable hitSlop={6} style={{ alignSelf: "flex-start" }} onPress={() => setExposed(all ? [] : [...new Set([...exposed, ...names])])}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: th.link }}>{all ? "すべて外す" : "すべて選ぶ"}</Text>
          </Pressable>
        </View>
      )}
      <View style={{ gap: 8 }}>
        <Hint small>使う前の扱い（すべての Bot に共通）。「禁止」は、Bot ごとの設定では外せません。</Hint>
        {p.tools.length > 1 && (
          <Select<ToolAction | "">
            title="まとめて変える"
            style={{ height: 32 }}
            value=""
            placeholder="まとめて変える…"
            options={[{ value: "", label: "まとめて変える…", disabled: true }, ...Object.entries(ACTION_LABEL).map(([a, label]) => ({ value: a as ToolAction, label }))]}
            onChange={(action) => {
              if (!action) return;
              setPolicies({ ...policies, ...Object.fromEntries(p.tools.map((t) => [t.name, { action, rules: policies[t.name]?.rules ?? [] }])) });
            }}
          />
        )}
      </View>
      <View style={{ gap: 12 }}>
        {p.tools.map((t) => (
          <View key={t.name} style={{ gap: 6 }}>
            <View>
              {/* Web と同じく、名前・呼び名・バッジを 1 行に続けて並べる */}
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 4, rowGap: 2 }}>
                <Checkbox
                  label={<Text style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: th.text }}>{t.label ?? t.name}</Text>}
                  checked={exposed.includes(t.name)}
                  onChange={(on) => setExposed(on ? [...exposed, t.name] : exposed.filter((n) => n !== t.name))}
                />
                <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: th.subtle }}>{t.callName}</Text>
                {p.changedTools?.includes(t.name) && <Badge tone="amber">変更あり</Badge>}
              </View>
              <Hint small>{t.description}</Hint>
            </View>
            {exposed.includes(t.name) && <PolicyEditor tool={t} value={policies[t.name]} inherit={`既定（${describeAction(undefined, t.defaultAction)}）`} onChange={(v) => set(t.name, v)} />}
          </View>
        ))}
      </View>
      {dirty && (
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button
            size="sm"
            onPress={() => {
              setPolicies(p.policies ?? {});
              setExposed(p.expose ?? names);
            }}
          >
            元に戻す
          </Button>
          <Button size="sm" variant="primary" loading={busy} onPress={() => void save()}>
            保存
          </Button>
        </View>
      )}
    </View>
  );
}

function ProviderForm({ kinds, initial, onClose, onLogin }: { kinds: ToolKind[]; initial?: ToolProviderView; onClose(): void; onLogin(id: string): Promise<void> }) {
  const { api } = useClient();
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
      if (needsLogin(saved)) {
        // Web では画面ごと移るので閉じないが、アプリではブラウザを開いたあと閉じる
        await onLogin(target);
        onClose();
        return;
      }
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
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!kind || missing || (!initial && (!newId || toolProviders.some((p) => p.id === newId)))} onPress={() => void submit()}>
            {willLogin ? "保存してログイン" : "保存"}
          </Button>
        </>
      }
    >
      {!initial && (
        <Field label="種類" hint={kind?.description}>
          <Select title="種類" value={kindId} onChange={setKindId} options={kinds.map((k) => ({ value: k.kind, label: k.label }))} />
        </Field>
      )}
      <Field label="名前">
        <Input maxLength={50} value={name} onChangeText={setName} placeholder={kind?.label} />
      </Field>
      {!initial && kind?.multiple && (
        <Field label="ID" hint={toolProviders.some((p) => p.id === newId) ? "この ID はもう使われています" : "英小文字・数字・- の 24 文字まで。道具の名前の先頭に付きます。作成後は変更できません"}>
          <Input value={id} onChangeText={setId} autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono }} />
        </Field>
      )}
      {fields.map((f) =>
        f.type === "boolean" ? (
          <Checkbox key={f.name} label={f.label} checked={config[f.name] === true} onChange={(v) => setConfig({ ...config, [f.name]: v })} />
        ) : f.type === "select" ? (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <Select title={f.label} value={String(config[f.name] ?? "")} options={f.options ?? []} onChange={(v) => setConfig({ ...config, [f.name]: v })} />
          </Field>
        ) : f.type === "secret" ? (
          <Field key={f.name} label={f.label} hint={initial?.secrets.includes(f.name) ? "保存済み。変えるときだけ入力してください" : (f.hint ?? "保存時に暗号化されます")}>
            {f.multiline ? (
              <Textarea
                rows={3}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="off"
                style={{ fontFamily: mono }}
                value={secrets[f.name] ?? ""}
                onChangeText={(v) => setSecrets({ ...secrets, [f.name]: v })}
              />
            ) : (
              <Input secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" value={secrets[f.name] ?? ""} onChangeText={(v) => setSecrets({ ...secrets, [f.name]: v })} />
            )}
          </Field>
        ) : f.type === "list" ? (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <ListInput value={config[f.name]} onChange={(v) => setConfig({ ...config, [f.name]: v })} />
          </Field>
        ) : (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <Input
              keyboardType={f.type === "number" ? "numeric" : f.type === "url" ? "url" : "default"}
              autoCapitalize={f.type === "text" ? "sentences" : "none"}
              autoCorrect={f.type === "text"}
              value={String(config[f.name] ?? "")}
              onChangeText={(v) => {
                const { [f.name]: _old, ...rest } = config;
                setConfig(v === "" ? rest : { ...rest, [f.name]: f.type === "number" ? Number(v) : v });
              }}
            />
          </Field>
        ),
      )}
    </Modal>
  );
}
