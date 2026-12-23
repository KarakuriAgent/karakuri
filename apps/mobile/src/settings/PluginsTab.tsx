// Web の settings/PluginsTab.tsx を移したもの
import { useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile } from "expo-file-system";
import { Pressable, ScrollView, Text, useColorScheme, View } from "react-native";
import { AlertTriangle, ChevronRight, ExternalLink, GitBranch, Power, RefreshCw, SlidersHorizontal, Trash2, Upload } from "lucide-react-native";
import { hasSettingsTab, type PluginInfoView, type PluginLogLine, type PluginSettingsView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Checkbox, confirmAsk, Field, Hint, Input, ListInput, mono, Select, Textarea, withoutBlankLines, type IconType } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useOpenSettings } from "./nav";
import { PluginTools } from "./PluginTools";

// Web と同じ色（Badge より濃い、rounded-full の札）。[ライト, ダーク] の [背景, 字]
const STATUS_BADGE: Record<PluginInfoView["status"], { label: string; light: [string, string]; dark: [string, string] }> = {
  active: { label: "稼働中", light: ["#d1fae5", "#065f46"], dark: ["#022c2299", "#6ee7b7"] },
  disabled: { label: "無効", light: ["#e4e4e7", "#3f3f46"], dark: ["#27272a", "#a1a1aa"] },
  degraded: { label: "一部エラー", light: ["#fef3c7", "#92400e"], dark: ["#451a0399", "#fcd34d"] },
  failed: { label: "読み込み失敗", light: ["#fee2e2", "#991b1b"], dark: ["#450a0a99", "#fca5a5"] },
};

/** Web の色のうち、テーマにないもの（ライトとダーク） */
function usePluginColors() {
  const dark = useColorScheme() === "dark";
  return {
    dark,
    // text-zinc-600 dark:text-zinc-400
    soft: dark ? "#a1a1aa" : "#52525b",
    // 切り替えの選んだ側（bg-white dark:bg-zinc-800）と、その外側（bg-zinc-100 dark:bg-zinc-900）
    segOn: dark ? "#27272a" : "#ffffff",
    segBg: dark ? "#18181b" : "#f4f4f5",
    // 注意の札（bg-amber-100 text-amber-900）と、公開 URL の注意（text-amber-700）
    warnCap: dark ? { bg: "#451a0399", fg: "#fcd34d" } : { bg: "#fef3c7", fg: "#78350f" },
    warnText: dark ? "#fbbf24" : "#b45309",
    // 使えなくした権限（bg-zinc-100 dark:bg-zinc-900 text-zinc-400）
    denied: { bg: dark ? "#18181b" : "#f4f4f5", fg: "#a1a1aa" },
    // plugins.json の読み込みエラー（border-red-200 dark:border-red-900）
    errBorder: dark ? "#7f1d1d" : "#fecaca",
  };
}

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
  "bots:read": { label: "Bot の会話を読む", warn: true },
  "bots:post": { label: "Bot の発言を足す", warn: true },
  models: { label: "モデルを使う" },
  "tools:call": { label: "道具を呼ぶ", warn: true },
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

/** 小さなラベル（Web の mb-1 block text-xs text-zinc-500） */
function SmallLabel({ children }: { children: string }) {
  const t = useTheme();
  return <Text style={{ marginBottom: 4, fontSize: 12, lineHeight: 16, color: t.subtle }}>{children}</Text>;
}

/** 開け閉めする見出し（Web の ChevronRight 付きのボタン） */
function Toggle({ open, onPress, icon: Icon, children, strong }: { open: boolean; onPress(): void; icon?: IconType; children: React.ReactNode; strong?: boolean }) {
  const t = useTheme();
  const color = strong ? t.label : t.subtle;
  return (
    <Pressable onPress={onPress} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: strong ? 6 : 4, alignSelf: "flex-start" }}>
      <ChevronRight size={14} color={color} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
      {Icon ? <Icon size={14} color={color} /> : null}
      {typeof children === "string" ? <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: strong ? "500" : "400", color }}>{children}</Text> : children}
    </Pressable>
  );
}

function InstallPluginCard() {
  const { api } = useClient();
  const { reloadConfig, report, toast } = useApp();
  const t = useTheme();
  const c = usePluginColors();
  const [mode, setMode] = useState<"zip" | "git">("git");
  const [gitUrl, setGitUrl] = useState("");
  const [ref, setRef] = useState("");
  const [path, setPath] = useState("");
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
        installed = await api.installPluginGit({ gitUrl: gitUrl.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}), ...(path.trim() ? { path: path.trim() } : {}), replace });
        setGitUrl("");
        setRef("");
        setPath("");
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
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 4,
          backgroundColor: on ? c.segOn : "transparent",
          // shadow-xs
          boxShadow: on ? [{ offsetX: 0, offsetY: 1, blurRadius: 2, color: "rgba(0,0,0,0.05)" }] : undefined,
        }}
      >
        <Icon size={14} color={on ? t.text : t.subtle} />
        <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: on ? "500" : "400", color: on ? t.text : t.subtle }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 16 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: "600", color: t.text }}>プラグインを追加</Text>
        <View style={{ flexDirection: "row", borderRadius: 8, backgroundColor: c.segBg, padding: 2 }}>
          {modeButton("git", GitBranch, "Git URL")}
          {modeButton("zip", Upload, "ZIP アップロード")}
        </View>
      </View>

      {mode === "git" ? (
        <View style={{ marginTop: 12, gap: 8 }}>
          <View>
            <SmallLabel>リポジトリ URL（https:// または git@...）</SmallLabel>
            <Input
              value={gitUrl}
              onChangeText={setGitUrl}
              placeholder="https://github.com/user/karakuri-home-assistant-plugin.git"
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
          </View>
          <View>
            <SmallLabel>ブランチ / タグ（任意）</SmallLabel>
            <Input value={ref} onChangeText={setRef} placeholder="main" editable={!busy} autoCapitalize="none" autoCorrect={false} />
          </View>
          <View>
            <SmallLabel>リポジトリ内のフォルダ（任意）</SmallLabel>
            <Input value={path} onChangeText={setPath} placeholder="plugin" editable={!busy} autoCapitalize="none" autoCorrect={false} />
          </View>
        </View>
      ) : (
        <View style={{ marginTop: 12 }}>
          <SmallLabel>プラグインの ZIP ファイル（20 MB まで）</SmallLabel>
          {/* Web の <input type="file">（枠の中に「ファイルを選択」の札と、選んだ名前） */}
          <Pressable
            disabled={busy}
            onPress={() => void pick().catch(report)}
            accessibilityRole="button"
            style={{ flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderColor: t.border, borderRadius: 8, backgroundColor: t.field, paddingHorizontal: 12, paddingVertical: 8, opacity: busy ? 0.5 : 1 }}
          >
            <View style={{ borderRadius: 6, backgroundColor: t.surface, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color: t.text }}>ファイルを選択</Text>
            </View>
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, lineHeight: 20, color: t.text }}>
              {file?.name ?? "選択されていません"}
            </Text>
          </Pressable>
        </View>
      )}

      <View style={{ marginTop: 12, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Checkbox label={<Text style={{ fontSize: 12, lineHeight: 16, color: c.soft }}>同じ ID のプラグインがあれば上書きする</Text>} checked={replace} onChange={setReplace} disabled={busy} />
        <Button variant="primary" size="sm" onPress={() => void submit()} disabled={busy || (mode === "zip" ? !file : !gitUrl.trim())}>
          {busy ? "導入中…" : "導入して有効にする"}
        </Button>
      </View>
    </View>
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
    <View style={{ marginTop: 12, gap: 12, borderRadius: 8, backgroundColor: t.nav, padding: 14 }}>
      {visible.map((f) => {
        if (f.type === "boolean") {
          return (
            <View key={f.name} style={{ gap: 4 }}>
              <Checkbox
                label={<Text style={{ fontSize: 14, fontWeight: "500", color: t.text }}>{f.label}</Text>}
                checked={Boolean(values[f.name])}
                onChange={(on) => setValues((v) => ({ ...v, [f.name]: on }))}
              />
              {f.hint ? <Hint small style={{ paddingLeft: 24 }}>{f.hint}</Hint> : null}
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
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  {f.multiline ? <Textarea rows={3} spellCheck={false} style={{ fontFamily: mono }} {...common} /> : <Input secureTextEntry {...common} />}
                </View>
                {saved && (
                <>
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
                </>
                )}
              </View>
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
            <Text key={i} style={{ fontSize: 12, lineHeight: 16, color: t.tones.red.fg }}>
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

/** Bot の会話を読む・外部チャットを送り込む・Bot の発言を足すプラグインに、使ってよい Bot を選ばせる */
const BOT_SCOPED_CAPS = ["bots:read", "bots:channel", "bots:post", "tools:call"];

function AllowedBots({ p }: { p: PluginInfoView }) {
  const { api } = useClient();
  const { bots, reloadConfig, report } = useApp();
  const t = useTheme();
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
    <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderColor: t.surface }}>
      <Text style={{ fontSize: 12, fontWeight: "500", color: t.label }}>使ってよい Bot</Text>
      <Hint small style={{ marginTop: 2 }}>
        読み書きや、承認のカードを出す先を、選んだ Bot の会話だけにします。変えるとプラグインを読み込み直します。
      </Hint>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6, marginTop: 8 }}>
        {bots.map((b) => (
          <Checkbox key={b.id} label={b.name} checked={allowed.has(b.id)} disabled={busy} onChange={(v) => void toggle(b.id, v)} />
        ))}
        {!bots.length ? <Hint small>Bot がありません</Hint> : null}
      </View>
    </View>
  );
}

function PluginCard({ p }: { p: PluginInfoView }) {
  const openSettingsTab = useOpenSettings();
  const { api } = useClient();
  const { reloadConfig, report, toast } = useApp();
  const t = useTheme();
  const c = usePluginColors();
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
  const denied = c.denied;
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
      ? `Git: ${p.origin.url}${p.origin.ref ? ` (${p.origin.ref})` : ""}${p.origin.path ? ` フォルダ: ${p.origin.path}` : ""}${p.origin.commit ? ` @ ${p.origin.commit.slice(0, 7)}` : ""}`
      : p.origin?.kind === "zip"
        ? `ZIP: ${p.origin.filename || "アップロード済み"}`
        : `${p.source.kind === "external" ? "外部パス" : "フォルダ"}: ${p.source.path}`;

  // border-zinc-100 dark:border-zinc-800/80
  const divider = { borderTopWidth: 1, borderColor: t.surface };
  const [badgeBg, badgeFg] = c.dark ? badge.dark : badge.light;

  return (
    <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 16 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Text style={{ fontSize: 16, lineHeight: 24, fontWeight: "600", color: t.text }}>{p.name}</Text>
            <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>{p.id}</Text>
            <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>v{p.version}</Text>
            <View style={{ borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: badgeBg }}>
              <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color: badgeFg }}>{badge.label}</Text>
            </View>
          </View>
          {p.description ? <Text style={{ marginTop: 4, fontSize: 14, lineHeight: 20, color: c.soft }}>{p.description}</Text> : null}
          <Text selectable style={{ marginTop: 4, fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>
            {origin}
          </Text>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          {hasSettingsTab(p) && (
            <Button size="sm" icon={ExternalLink} onPress={() => openSettingsTab(`/settings/plugin/${encodeURIComponent(p.id)}`)}>
              設定
            </Button>
          )}
          {p.origin?.kind === "git" && (
            <Button size="sm" icon={RefreshCw} onPress={() => void updateGit()} disabled={busy}>
              更新
            </Button>
          )}
          <Button size="sm" icon={Power} onPress={() => void toggleEnabled()} disabled={busy}>
            {p.status === "disabled" ? "有効にする" : "無効にする"}
          </Button>
          <Button size="sm" variant="danger" icon={Trash2} accessibilityLabel="削除" onPress={() => void remove()} disabled={busy} />
        </View>
      </View>

      {p.error ? (
        <View style={{ marginTop: 12 }}>
          <ErrorBox>
            <Text selectable style={{ fontSize: 14, lineHeight: 20, color: t.tones.red.fg }}>
              {p.error}
            </Text>
          </ErrorBox>
        </View>
      ) : null}

      {p.capabilities.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
          {p.capabilities.map((cap) => {
            const info = CAP_LABEL[cap] ?? { label: cap };
            const tone = info.warn ? c.warnCap : t.tones.zinc;
            return (
              <View key={cap} style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: tone.bg }}>
                {info.warn && <AlertTriangle size={12} color={tone.fg} />}
                <Text style={{ fontSize: 12, lineHeight: 16, color: tone.fg }}>{info.label}</Text>
              </View>
            );
          })}
          {p.deniedCapabilities.map((cap) => (
            <View key={`deny:${cap}`} style={{ borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: denied.bg }}>
              <Text style={{ fontSize: 12, lineHeight: 16, color: denied.fg, textDecorationLine: "line-through" }}>{(CAP_LABEL[cap] ?? { label: cap }).label}</Text>
            </View>
          ))}
        </View>
      )}

      {p.registered.httpPublic && (
        <Text style={{ marginTop: 8, fontSize: 12, lineHeight: 16, color: c.warnText }}>
          外部からログインなしでアクセスできる公開 URL（<Text style={{ fontFamily: mono }}>/webhooks/plugins/{p.id}/*</Text>）が有効です。
        </Text>
      )}

      {regParts.length > 0 && (
        <Hint small style={{ marginTop: 8 }}>
          {regParts.join(" · ")}
        </Hint>
      )}
      <AllowedBots p={p} />
      <PluginTools p={p} />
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Toggle open={openLogs} onPress={toggleLogs}>
            ログ
          </Toggle>
          {openLogs && (
            <Pressable onPress={() => void loadLogs()} disabled={loadingLogs} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: loadingLogs ? 0.5 : 1 }}>
              <RefreshCw size={12} color={t.subtle} />
              <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>更新</Text>
            </Pressable>
          )}
        </View>
        {openLogs && (
          <ScrollView nestedScrollEnabled style={{ marginTop: 8, maxHeight: 224, borderRadius: 8, backgroundColor: t.nav }} contentContainerStyle={{ padding: 8 }}>
            {loadingLogs && !logs ? (
              <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: "#a1a1aa" }}>読み込み中…</Text>
            ) : !logs || logs.length === 0 ? (
              <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: "#a1a1aa" }}>ログはありません</Text>
            ) : (
              logs.map((l, i) => (
                <Text key={i} selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.label }}>
                  <Text style={{ color: "#a1a1aa" }}>{l.at.slice(11, 19)}</Text>{" "}
                  <Text style={{ color: l.level === "error" ? t.danger : l.level === "warn" ? t.warn : t.subtle }}>{l.level.toUpperCase()}</Text> {l.message}
                  {l.data ? ` ${JSON.stringify(l.data)}` : ""}
                </Text>
              ))
            )}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

export function PluginsTab() {
  const { plugins } = useApp();
  const t = useTheme();
  const c = usePluginColors();

  return (
    <View style={{ gap: 16 }}>
      <InstallPluginCard />

      <View style={{ borderRadius: 12, backgroundColor: t.nav, padding: 14 }}>
        <Text style={{ fontSize: 12, lineHeight: 16, color: c.soft }}>
          導入したプラグインは <Text style={{ fontFamily: mono }}>{plugins.pluginsDir || "~/.karakuri/plugins"}</Text>{" "}
          配下にのみ展開され、即座に反映されます。手元で開発中のフォルダを直接参照したい場合は{" "}
          <Text style={{ fontFamily: mono }}>{plugins.configPath || "~/.karakuri/plugins.json"}</Text> からも登録できます。
        </Text>
      </View>

      {plugins.configError ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, borderWidth: 1, borderColor: c.errBorder, borderRadius: 12, backgroundColor: t.tones.red.bg, padding: 16 }}>
          <AlertTriangle size={16} color={t.tones.red.fg} style={{ marginTop: 2 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: t.tones.red.fg }}>plugins.json を読み込めませんでした</Text>
            <Text selectable style={{ marginTop: 2, fontSize: 14, lineHeight: 20, color: t.tones.red.fg }}>
              {plugins.configError}
            </Text>
          </View>
        </View>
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
