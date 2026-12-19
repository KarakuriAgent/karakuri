// Web の settings/PluginsTab.tsx を移したもの
import { useState } from "react";
import { router } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile } from "expo-file-system";
import { Pressable, ScrollView, Text, View } from "react-native";
import { AlertTriangle, ChevronRight, ExternalLink, GitBranch, Power, RefreshCw, SlidersHorizontal, Trash2, Upload } from "lucide-react-native";
import type { PluginInfoView, PluginLogLine, PluginSettingsView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, Checkbox, confirmAsk, Field, H2, Hint, Input, ListInput, mono, Select, Textarea, Txt, withoutBlankLines, type IconType, type Tone } from "../ui/kit";
import { useTheme } from "../ui/theme";

const STATUS_BADGE: Record<PluginInfoView["status"], { label: string; tone: Tone }> = {
  active: { label: "稼働中", tone: "green" },
  disabled: { label: "無効", tone: "zinc" },
  degraded: { label: "一部エラー", tone: "amber" },
  failed: { label: "読み込み失敗", tone: "red" },
};

const CAP_LABEL: Record<string, { label: string; warn?: boolean }> = {
  tools: { label: "道具" },
  prompts: { label: "プロンプト" },
  hooks: { label: "フック" },
  push: { label: "通知先" },
  storage: { label: "データ保存" },
  secrets: { label: "秘密保管" },
  "events:read": { label: "イベント購読" },
  "bots:event": { label: "外部イベント起動", warn: true },
  "bots:channel": { label: "外部チャット窓口", warn: true },
  http: { label: "認証付き API" },
  "http:public": { label: "公開 URL（ログインなし）", warn: true },
  ui: { label: "独自画面" },
};

/** 赤い注意書き（Web の bg-red-50 の箱） */
function ErrorBox({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: 8, backgroundColor: t.tones.red.bg, paddingHorizontal: 12, paddingVertical: 8 }}>
      <AlertTriangle size={16} color={t.tones.red.fg} style={{ marginTop: 2 }} />
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** 開け閉めする見出し（Web の ChevronRight 付きのボタン） */
function Toggle({ open, onPress, icon: Icon, children, strong }: { open: boolean; onPress(): void; icon?: IconType; children: React.ReactNode; strong?: boolean }) {
  const t = useTheme();
  const color = strong ? t.label : t.muted;
  return (
    <Pressable onPress={onPress} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", minHeight: 28 }}>
      <ChevronRight size={14} color={color} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
      {Icon ? <Icon size={14} color={color} /> : null}
      {typeof children === "string" ? <Text style={{ fontSize: 12, fontWeight: strong ? "500" : "400", color }}>{children}</Text> : children}
    </Pressable>
  );
}

function InstallPluginCard() {
  const { api } = useClient();
  const { reloadConfig, report, toast } = useApp();
  const t = useTheme();
  const [mode, setMode] = useState<"zip" | "git">("git");
  const [gitUrl, setGitUrl] = useState("");
  const [ref, setRef] = useState("");
  const [file, setFile] = useState<{ name: string; uri: string } | null>(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: ["application/zip", "application/x-zip-compressed"], copyToCacheDirectory: true });
    const a = r.assets?.[0];
    if (a) setFile({ name: a.name, uri: a.uri });
  };

  const submit = async () => {
    setBusy(true);
    try {
      let installed: PluginInfoView;
      if (mode === "zip") {
        if (!file) throw new Error("ZIP ファイルを選んでください");
        installed = await api.installPluginZip(new FsFile(file.uri), replace);
        setFile(null);
      } else {
        if (!gitUrl.trim()) throw new Error("Git リポジトリの URL を入力してください");
        installed = await api.installPluginGit({ gitUrl: gitUrl.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}), replace });
        setGitUrl("");
        setRef("");
      }
      await reloadConfig();
      toast(`プラグイン「${installed.name}」を導入しました`, installed.status === "active" ? "success" : "info");
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  };

  const modeButton = (m: "git" | "zip", Icon: IconType, label: string) => {
    const on = mode === m;
    return (
      <Pressable
        onPress={() => setMode(m)}
        style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: on ? t.field : "transparent" }}
      >
        <Icon size={14} color={on ? t.text : t.muted} />
        <Text style={{ fontSize: 12, fontWeight: on ? "500" : "400", color: on ? t.text : t.muted }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <Card padding={16} style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <H2 style={{ fontSize: 14 }}>プラグインを追加</H2>
        <View style={{ flexDirection: "row", borderRadius: 8, backgroundColor: t.surface, padding: 2 }}>
          {modeButton("git", GitBranch, "Git URL")}
          {modeButton("zip", Upload, "ZIP アップロード")}
        </View>
      </View>

      {mode === "git" ? (
        <View style={{ gap: 8 }}>
          <Field label="リポジトリ URL（https:// または git@...）">
            <Input
              value={gitUrl}
              onChangeText={setGitUrl}
              placeholder="https://github.com/user/karakuri-home-assistant-plugin.git"
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
          </Field>
          <Field label="ブランチ / タグ（任意）">
            <Input value={ref} onChangeText={setRef} placeholder="main" editable={!busy} autoCapitalize="none" autoCorrect={false} />
          </Field>
        </View>
      ) : (
        <Field label="プラグインの ZIP ファイル（20 MB まで）">
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Button size="sm" icon={Upload} disabled={busy} onPress={() => void pick().catch(report)}>
              ファイルを選ぶ
            </Button>
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: file ? t.text : t.muted }}>
              {file?.name ?? "選ばれていません"}
            </Text>
          </View>
        </Field>
      )}

      <Checkbox label={<Text style={{ fontSize: 12, color: t.label }}>同じ ID のプラグインがあれば上書きする</Text>} checked={replace} onChange={setReplace} disabled={busy} />
      <Button variant="primary" size="sm" style={{ alignSelf: "flex-end" }} onPress={() => void submit()} disabled={busy || (mode === "zip" ? !file : !gitUrl.trim())}>
        {busy ? "導入中…" : "導入して有効にする"}
      </Button>
    </Card>
  );
}

function PluginSettingsForm({ pluginId, settings }: { pluginId: string; settings: PluginSettingsView }) {
  const { api } = useClient();
  const { reloadConfig, report, toast } = useApp();
  const t = useTheme();
  const [values, setValues] = useState<Record<string, unknown>>(settings.values);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [clearSecrets, setClearSecrets] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [refreshErrors, setRefreshErrors] = useState<string[]>([]);

  const visible = settings.fields.filter((f) => !f.when || [f.when.value].flat().includes(String(values[f.when.field] ?? "")));
  const missing = visible.some((f) => {
    if (!f.required || f.type === "boolean") return false;
    if (f.type === "secret") return !secrets[f.name] && (!settings.secrets.includes(f.name) || clearSecrets.has(f.name));
    if (f.type === "list") return !Array.isArray(values[f.name]) || !(values[f.name] as string[]).some((x) => x.trim());
    return values[f.name] === undefined || values[f.name] === "";
  });

  const save = async () => {
    setBusy(true);
    setRefreshErrors([]);
    try {
      const secretPayload: Record<string, string | null> = {};
      for (const name of clearSecrets) secretPayload[name] = null;
      for (const [k, v] of Object.entries(secrets)) {
        if (v) secretPayload[k] = v;
      }
      const res = await api.updatePluginSettings(pluginId, {
        values: withoutBlankLines(settings.fields, values),
        ...(Object.keys(secretPayload).length ? { secrets: secretPayload } : {}),
      });
      setSecrets({});
      setClearSecrets(new Set());
      setRefreshErrors(res.refreshErrors);
      await reloadConfig();
      if (res.refreshErrors.length) {
        toast("設定を保存しましたが、接続確認でエラーがありました", "error");
      } else {
        toast("プラグイン設定を保存しました", "success");
      }
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ marginTop: 12, gap: 12, borderRadius: 8, backgroundColor: t.surface, padding: 14 }}>
      {visible.map((f) => {
        if (f.type === "boolean") {
          return (
            <View key={f.name} style={{ gap: 4 }}>
              <Checkbox
                label={<Text style={{ fontSize: 14, fontWeight: "500", color: t.text }}>{f.label}</Text>}
                checked={Boolean(values[f.name])}
                onChange={(on) => setValues((v) => ({ ...v, [f.name]: on }))}
              />
              {f.hint ? <Hint small>{f.hint}</Hint> : null}
            </View>
          );
        }
        if (f.type === "secret") {
          const saved = settings.secrets.includes(f.name) && !clearSecrets.has(f.name);
          const common = {
            autoComplete: "new-password" as const,
            autoCapitalize: "none" as const,
            autoCorrect: false,
            value: secrets[f.name] ?? "",
            onChangeText: (val: string) => {
              setSecrets((s) => ({ ...s, [f.name]: val }));
              if (val)
                setClearSecrets((c) => {
                  const n = new Set(c);
                  n.delete(f.name);
                  return n;
                });
            },
            placeholder: saved ? "（保存済み。変えるときだけ入力）" : f.required ? "必須" : "",
            editable: !busy,
          };
          return (
            <Field key={f.name} label={f.label} hint={f.hint}>
              {f.multiline ? <Textarea rows={3} spellCheck={false} style={{ fontFamily: mono }} {...common} /> : <Input secureTextEntry {...common} />}
              {saved && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Badge tone="green">保存済み</Badge>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => {
                      setClearSecrets((c) => new Set(c).add(f.name));
                      setSecrets((s) => {
                        const { [f.name]: _x, ...rest } = s;
                        return rest;
                      });
                    }}
                  >
                    消す
                  </Button>
                </View>
              )}
            </Field>
          );
        }
        if (f.type === "select") {
          return (
            <Field key={f.name} label={f.label} hint={f.hint}>
              <Select
                title={f.label}
                value={String(values[f.name] ?? "")}
                options={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
                onChange={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))}
                disabled={busy}
              />
            </Field>
          );
        }
        if (f.type === "list") {
          return (
            <Field key={f.name} label={f.label} hint={f.hint}>
              <ListInput value={values[f.name]} onChange={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))} placeholder={f.required ? "必須" : ""} editable={!busy} />
            </Field>
          );
        }
        return (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <Input
              keyboardType={f.type === "number" ? "numeric" : f.type === "url" ? "url" : "default"}
              autoCapitalize={f.type === "url" ? "none" : undefined}
              value={values[f.name] === undefined || values[f.name] === null ? "" : String(values[f.name])}
              onChangeText={(raw) => setValues((v) => ({ ...v, [f.name]: f.type === "number" ? (raw === "" ? undefined : Number(raw)) : raw }))}
              placeholder={f.required ? "必須" : ""}
              editable={!busy}
            />
          </Field>
        );
      })}
      {refreshErrors.length > 0 && (
        <View style={{ borderRadius: 8, backgroundColor: t.tones.red.bg, paddingHorizontal: 12, paddingVertical: 8, gap: 2 }}>
          {refreshErrors.map((err, i) => (
            <Text key={i} style={{ fontSize: 12, color: t.tones.red.fg }}>
              {err}
            </Text>
          ))}
        </View>
      )}
      <Button variant="primary" size="sm" style={{ alignSelf: "flex-end" }} onPress={() => void save()} disabled={busy || missing}>
        {busy ? "保存・確認中…" : "設定を保存"}
      </Button>
    </View>
  );
}

function PluginCard({ p }: { p: PluginInfoView }) {
  const { api } = useClient();
  const { reloadConfig, report, toast } = useApp();
  const t = useTheme();
  const hasMissingSetting = !!p.settings?.fields.some((f) => {
    if (!f.required || f.type === "boolean") return false;
    if (f.type === "secret") return !p.settings!.secrets.includes(f.name);
    const v = p.settings!.values[f.name];
    return v === undefined || v === "" || (Array.isArray(v) && !v.length);
  });
  const [openSettings, setOpenSettings] = useState(hasMissingSetting);
  const [openLogs, setOpenLogs] = useState(false);
  const [logs, setLogs] = useState<PluginLogLine[] | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadLogs = async () => {
    setLoadingLogs(true);
    try {
      const r = await api.pluginLogs(p.id);
      setLogs(r.logs);
    } catch (e) {
      report(e);
    } finally {
      setLoadingLogs(false);
    }
  };

  const toggleLogs = () => {
    const next = !openLogs;
    setOpenLogs(next);
    if (next && logs === null) void loadLogs();
  };

  const toggleEnabled = async () => {
    setBusy(true);
    try {
      const enable = p.status === "disabled";
      await api.updatePluginConfig(p.id, { enabled: enable });
      await reloadConfig();
      toast(`「${p.name}」を${enable ? "有効" : "無効"}にしました`, "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  const updateGit = async () => {
    setBusy(true);
    try {
      const updated = await api.updatePluginGit(p.id);
      await reloadConfig();
      toast(`「${updated.name}」を更新しました（v${updated.version}）`, "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const msg =
      p.source.kind === "external"
        ? `「${p.name}」の登録を解除しますか？（外部フォルダのファイル自体は残ります）`
        : `「${p.name}」を削除しますか？（plugins フォルダ内のファイルも消えます）`;
    if (!(await confirmAsk(msg, { ok: "削除", destructive: true }))) return;
    setBusy(true);
    try {
      await api.deletePlugin(p.id);
      await reloadConfig();
      toast(`「${p.name}」を削除しました`, "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  const badge = STATUS_BADGE[p.status];
  const regParts: string[] = [];
  if (p.registered.toolDrivers.length) regParts.push(`道具: ${p.registered.toolDrivers.join(", ")}`);
  if (p.registered.prompts.length) regParts.push(`プロンプト: ${p.registered.prompts.length}`);
  if (p.registered.hooks.length) regParts.push(`フック: ${p.registered.hooks.length}`);
  if (p.registered.pushSenders.length) regParts.push(`通知先: ${p.registered.pushSenders.join(", ")}`);
  if (p.registered.http) regParts.push(`API: /v1/plugins/${p.id}/api/*`);
  if (p.registered.websocket) regParts.push(`WebSocket 中継: /v1/plugins/${p.id}/ws/*`);
  if (p.registered.httpPublic) regParts.push(`公開 URL: /webhooks/plugins/${p.id}/*`);
  if (p.ui?.pages.length) regParts.push(`画面: ${p.ui.pages.map((x) => x.label).join(", ")}`);

  const origin =
    p.origin?.kind === "git"
      ? `Git: ${p.origin.url}${p.origin.ref ? ` (${p.origin.ref})` : ""}${p.origin.commit ? ` @ ${p.origin.commit.slice(0, 7)}` : ""}`
      : p.origin?.kind === "zip"
        ? `ZIP: ${p.origin.filename || "アップロード済み"}`
        : `${p.source.kind === "external" ? "外部パス" : "フォルダ"}: ${p.source.path}`;

  const divider = { borderTopWidth: 1, borderColor: t.cardBorder };

  return (
    <Card padding={16} style={{ gap: 0 }}>
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 }}>
          <Txt style={{ fontWeight: "600" }}>{p.name}</Txt>
          <Text style={{ fontFamily: mono, fontSize: 12, color: t.muted }}>{p.id}</Text>
          <Text style={{ fontSize: 12, color: t.muted }}>v{p.version}</Text>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </View>
        {p.description ? <Text style={{ fontSize: 14, lineHeight: 20, color: t.label }}>{p.description}</Text> : null}
        <Text selectable style={{ fontFamily: mono, fontSize: 12, color: t.muted }}>
          {origin}
        </Text>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 12 }}>
        {p.origin?.kind === "git" && (
          <Button size="sm" icon={RefreshCw} loading={busy} onPress={() => void updateGit()} disabled={busy}>
            更新
          </Button>
        )}
        <Button size="sm" icon={Power} onPress={() => void toggleEnabled()} disabled={busy}>
          {p.status === "disabled" ? "有効にする" : "無効にする"}
        </Button>
        <Button size="sm" variant="danger" icon={Trash2} accessibilityLabel="削除" onPress={() => void remove()} disabled={busy} />
      </View>
      {p.ui?.settingsTab && p.uiEntries?.settingsTab && (
        <View style={{ marginTop: 8 }}>
          <Button size="sm" icon={ExternalLink} onPress={() => router.push(`/settings/plugin/${encodeURIComponent(p.id)}`)}>
            設定
          </Button>
        </View>
      )}

      {p.error ? (
        <View style={{ marginTop: 12 }}>
          <ErrorBox>
            <Text selectable style={{ fontSize: 14, color: t.tones.red.fg }}>
              {p.error}
            </Text>
          </ErrorBox>
        </View>
      ) : null}

      {p.capabilities.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
          {p.capabilities.map((c) => {
            const info = CAP_LABEL[c] ?? { label: c };
            const tone = info.warn ? t.tones.amber : t.tones.zinc;
            return (
              <View key={c} style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: tone.bg }}>
                {info.warn && <AlertTriangle size={12} color={tone.fg} />}
                <Text style={{ fontSize: 12, color: tone.fg }}>{info.label}</Text>
              </View>
            );
          })}
          {p.deniedCapabilities.map((c) => (
            <View key={`deny:${c}`} style={{ borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: t.surface }}>
              <Text style={{ fontSize: 12, color: t.placeholder, textDecorationLine: "line-through" }}>{(CAP_LABEL[c] ?? { label: c }).label}</Text>
            </View>
          ))}
        </View>
      )}

      {p.registered.httpPublic && (
        <Text style={{ marginTop: 8, fontSize: 12, lineHeight: 17, color: t.warn }}>
          外部からログインなしでアクセスできる公開 URL（<Text style={{ fontFamily: mono }}>/webhooks/plugins/{p.id}/*</Text>）が有効です。
        </Text>
      )}

      {regParts.length > 0 && (
        <Hint small style={{ marginTop: 8 }}>
          {regParts.join(" · ")}
        </Hint>
      )}
      {p.settings && p.settings.fields.length > 0 && (
        <View style={[divider, { marginTop: 12, paddingTop: 10 }]}>
          <Toggle open={openSettings} onPress={() => setOpenSettings((v) => !v)} icon={SlidersHorizontal} strong>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: t.label }}>プラグイン設定</Text>
              {hasMissingSetting && <Badge tone="amber">未設定あり</Badge>}
            </View>
          </Toggle>
          {openSettings && <PluginSettingsForm key={JSON.stringify([p.settings.values, p.settings.secrets])} pluginId={p.id} settings={p.settings} />}
        </View>
      )}

      <View style={[divider, { marginTop: 12, paddingTop: 8 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Toggle open={openLogs} onPress={toggleLogs}>
            ログ
          </Toggle>
          {openLogs && (
            <Pressable onPress={() => void loadLogs()} disabled={loadingLogs} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: loadingLogs ? 0.5 : 1 }}>
              <RefreshCw size={12} color={t.muted} />
              <Text style={{ fontSize: 12, color: t.muted }}>更新</Text>
            </Pressable>
          )}
        </View>
        {openLogs && (
          <ScrollView nestedScrollEnabled style={{ marginTop: 8, maxHeight: 224, borderRadius: 8, backgroundColor: t.surface }} contentContainerStyle={{ padding: 8, gap: 2 }}>
            {loadingLogs && !logs ? (
              <Text style={{ fontFamily: mono, fontSize: 12, color: t.placeholder }}>読み込み中…</Text>
            ) : !logs || logs.length === 0 ? (
              <Text style={{ fontFamily: mono, fontSize: 12, color: t.placeholder }}>ログはありません</Text>
            ) : (
              logs.map((l, i) => (
                <Text key={i} selectable style={{ fontFamily: mono, fontSize: 12, color: t.label }}>
                  <Text style={{ color: t.placeholder }}>{l.at.slice(11, 19)}</Text>{" "}
                  <Text style={{ color: l.level === "error" ? t.danger : l.level === "warn" ? t.warn : t.muted }}>{l.level.toUpperCase()}</Text> {l.message}
                  {l.data ? ` ${JSON.stringify(l.data)}` : ""}
                </Text>
              ))
            )}
          </ScrollView>
        )}
      </View>
    </Card>
  );
}

export function PluginsTab() {
  const { plugins } = useApp();
  const t = useTheme();

  return (
    <View style={{ gap: 16 }}>
      <InstallPluginCard />

      <View style={{ borderRadius: 12, backgroundColor: t.surface, padding: 14 }}>
        <Text style={{ fontSize: 12, lineHeight: 18, color: t.label }}>
          導入したプラグインは <Text style={{ fontFamily: mono }}>{plugins.pluginsDir || "~/.karakuri/plugins"}</Text>{" "}
          配下にのみ展開され、即座に反映されます。手元で開発中のフォルダを直接参照したい場合は{" "}
          <Text style={{ fontFamily: mono }}>{plugins.configPath || "~/.karakuri/plugins.json"}</Text> からも登録できます。
        </Text>
      </View>

      {plugins.configError ? (
        <ErrorBox>
          <Text style={{ fontSize: 14, fontWeight: "500", color: t.tones.red.fg }}>plugins.json を読み込めませんでした</Text>
          <Text selectable style={{ marginTop: 2, fontSize: 14, color: t.tones.red.fg }}>
            {plugins.configError}
          </Text>
        </ErrorBox>
      ) : null}

      {plugins.plugins.length === 0 ? (
        <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: t.cardBorder, borderRadius: 12, padding: 32 }}>
          <Hint style={{ textAlign: "center" }}>導入済みのプラグインはまだありません。</Hint>
        </View>
      ) : (
        <View style={{ gap: 12 }}>
          {plugins.plugins.map((p) => (
            <PluginCard key={p.id} p={p} />
          ))}
        </View>
      )}
    </View>
  );
}
