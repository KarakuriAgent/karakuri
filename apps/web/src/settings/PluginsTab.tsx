import { useRef, useState } from "react";
import { AlertTriangle, ChevronRight, ExternalLink, GitBranch, Power, RefreshCw, SlidersHorizontal, Trash2, Upload } from "lucide-react";
import { hasSettingsTab } from "@karakuri/client";
import { PluginTools } from "./PluginTools";
import { api, type PluginInfoView, type PluginLogLine, type PluginSettingsView } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Badge, Button, Checkbox, cx, Field, Input, ListInput, Select, Textarea, withoutBlankLines } from "../components/ui";

const STATUS_BADGE: Record<PluginInfoView["status"], { label: string; cls: string }> = {
  active: { label: "稼働中", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300" },
  disabled: { label: "無効", cls: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400" },
  degraded: { label: "一部エラー", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" },
  failed: { label: "読み込み失敗", cls: "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300" },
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
  "bots:read": { label: "Bot の会話を読む", warn: true },
  "bots:post": { label: "Bot の発言を足す", warn: true },
  models: { label: "モデルを使う" },
  "tools:call": { label: "道具を呼ぶ", warn: true },
  http: { label: "認証付き API" },
  "http:public": { label: "公開 URL（ログインなし）", warn: true },
  ui: { label: "独自画面" },
};

function InstallPluginCard() {
  const { reloadConfig, report, toast } = useApp();
  const [mode, setMode] = useState<"zip" | "git">("git");
  const [gitUrl, setGitUrl] = useState("");
  const [ref, setRef] = useState("");
  const [path, setPath] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      let installed: PluginInfoView;
      if (mode === "zip") {
        if (!file) throw new Error("ZIP ファイルを選んでください");
        installed = await api.installPluginZip(file, replace);
        setFile(null);
        if (fileRef.current) fileRef.current.value = "";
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

  return (
    <form onSubmit={(e) => void submit(e)} className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">プラグインを追加</h2>
        <div className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-xs dark:bg-zinc-900">
          <button
            type="button"
            onClick={() => setMode("git")}
            className={cx(
              "inline-flex items-center gap-1 rounded-md px-2.5 py-1",
              mode === "git" ? "bg-white font-medium shadow-xs dark:bg-zinc-800" : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200",
            )}
          >
            <GitBranch className="size-3.5" /> Git URL
          </button>
          <button
            type="button"
            onClick={() => setMode("zip")}
            className={cx(
              "inline-flex items-center gap-1 rounded-md px-2.5 py-1",
              mode === "zip" ? "bg-white font-medium shadow-xs dark:bg-zinc-800" : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200",
            )}
          >
            <Upload className="size-3.5" /> ZIP アップロード
          </button>
        </div>
      </div>

      {mode === "git" ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-zinc-500">リポジトリ URL（https:// または git@...）</label>
            <Input
              value={gitUrl}
              onChange={(e) => setGitUrl(e.target.value)}
              placeholder="https://github.com/user/karakuri-home-assistant-plugin.git"
              disabled={busy}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">ブランチ / タグ（任意）</label>
            <Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="main" disabled={busy} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">リポジトリ内のフォルダ（任意）</label>
            <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="plugin" disabled={busy} />
          </div>
        </div>
      ) : (
        <div className="mt-3">
          <label className="mb-1 block text-xs text-zinc-500">プラグインの ZIP ファイル（20 MB まで）</label>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            disabled={busy}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-2.5 file:py-1 file:text-xs file:font-medium dark:border-zinc-700 dark:bg-zinc-900 dark:file:bg-zinc-800"
          />
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} disabled={busy} />
          同じ ID のプラグインがあれば上書きする
        </label>
        <Button type="submit" variant="primary" size="sm" disabled={busy || (mode === "zip" ? !file : !gitUrl.trim())}>
          {busy ? "導入中…" : "導入して有効にする"}
        </Button>
      </div>
    </form>
  );
}

function PluginSettingsForm({ pluginId, settings }: { pluginId: string; settings: PluginSettingsView }) {
  const { reloadConfig, report, toast } = useApp();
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

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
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
    <form onSubmit={(e) => void save(e)} className="mt-3 space-y-3 rounded-lg bg-zinc-50 p-3.5 dark:bg-zinc-900/70">
      {visible.map((f) => {
        if (f.type === "boolean") {
          return (
            <div key={f.name} className="space-y-1">
              <Checkbox
                label={<span className="text-sm font-medium">{f.label}</span>}
                checked={Boolean(values[f.name])}
                onChange={(on) => setValues((v) => ({ ...v, [f.name]: on }))}
              />
              {f.hint && <p className="pl-6 text-xs text-zinc-500">{f.hint}</p>}
            </div>
          );
        }
        if (f.type === "secret") {
          const saved = settings.secrets.includes(f.name) && !clearSecrets.has(f.name);
          return (
            <Field key={f.name} label={f.label} hint={f.hint}>
              <div className="flex items-center gap-2">
{(() => {
                  const common = {
                    autoComplete: "new-password",
                    value: secrets[f.name] ?? "",
                    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                      const val = e.target.value;
                      setSecrets((s) => ({ ...s, [f.name]: val }));
                      if (val) setClearSecrets((c) => { const n = new Set(c); n.delete(f.name); return n; });
                    },
                    placeholder: saved ? "（保存済み。変えるときだけ入力）" : f.required ? "必須" : "",
                    disabled: busy,
                  };
                  return f.multiline ? <Textarea rows={3} spellCheck={false} className="font-mono" {...common} /> : <Input type="password" {...common} />;
                })()}
                {saved && (
                  <>
                    <Badge tone="green">保存済み</Badge>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setClearSecrets((c) => new Set(c).add(f.name));
                        setSecrets((s) => { const { [f.name]: _x, ...rest } = s; return rest; });
                      }}
                    >
                      消す
                    </Button>
                  </>
                )}
              </div>
            </Field>
          );
        }
        if (f.type === "select") {
          return (
            <Field key={f.name} label={f.label} hint={f.hint}>
              <Select
                value={String(values[f.name] ?? "")}
                onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                disabled={busy}
              >
                {(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          );
        }
        if (f.type === "list") {
          return (
            <Field key={f.name} label={f.label} hint={f.hint}>
              <ListInput value={values[f.name]} onChange={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))} placeholder={f.required ? "必須" : ""} disabled={busy} />
            </Field>
          );
        }
        return (
          <Field key={f.name} label={f.label} hint={f.hint}>
            <Input
              type={f.type === "number" ? "number" : f.type === "url" ? "url" : "text"}
              value={values[f.name] === undefined || values[f.name] === null ? "" : String(values[f.name])}
              onChange={(e) => {
                const raw = e.target.value;
                setValues((v) => ({ ...v, [f.name]: f.type === "number" ? (raw === "" ? undefined : Number(raw)) : raw }));
              }}
              placeholder={f.required ? "必須" : ""}
              disabled={busy}
            />
          </Field>
        );
      })}
      {refreshErrors.length > 0 && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/50 dark:text-red-300">
          {refreshErrors.map((err, i) => (
            <div key={i} className="break-all">{err}</div>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" size="sm" disabled={busy || missing}>
          {busy ? "保存・確認中…" : "設定を保存"}
        </Button>
      </div>
    </form>
  );
}

/** Bot の会話を読む・外部チャットを送り込む・Bot の発言を足すプラグインに、使ってよい Bot を選ばせる */
const BOT_SCOPED_CAPS = ["bots:read", "bots:channel", "bots:post", "tools:call"];

function AllowedBots({ p }: { p: PluginInfoView }) {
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

function PluginCard({ p }: { p: PluginInfoView }) {
  const { reloadConfig, report, toast } = useApp();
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
    if (!confirm(msg)) return;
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

  return (
    <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{p.name}</span>
            <span className="font-mono text-xs text-zinc-500">{p.id}</span>
            <span className="text-xs text-zinc-500">v{p.version}</span>
            <span className={cx("rounded-full px-2 py-0.5 text-xs font-medium", badge.cls)}>{badge.label}</span>
          </div>
          {p.description && <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{p.description}</p>}
          {p.origin?.kind === "git" ? (
            <p className="mt-1 font-mono text-xs text-zinc-500 break-all">
              Git: {p.origin.url}
              {p.origin.ref ? ` (${p.origin.ref})` : ""}
              {p.origin.path ? ` フォルダ: ${p.origin.path}` : ""}
              {p.origin.commit ? ` @ ${p.origin.commit.slice(0, 7)}` : ""}
            </p>
          ) : p.origin?.kind === "zip" ? (
            <p className="mt-1 font-mono text-xs text-zinc-500 break-all">ZIP: {p.origin.filename || "アップロード済み"}</p>
          ) : (
            <p className="mt-1 font-mono text-xs text-zinc-500 break-all">
              {p.source.kind === "external" ? "外部パス" : "フォルダ"}: {p.source.path}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasSettingsTab(p) && (
            <Button size="sm" onClick={() => navigate(`/settings/plugin/${encodeURIComponent(p.id)}`)}>
              <ExternalLink className="size-3.5" /> 設定
            </Button>
          )}
          {p.origin?.kind === "git" && (
            <Button size="sm" onClick={() => void updateGit()} disabled={busy}>
              <RefreshCw className={cx("size-3.5", busy && "animate-spin")} /> 更新
            </Button>
          )}
          <Button size="sm" onClick={() => void toggleEnabled()} disabled={busy}>
            <Power className="size-3.5" /> {p.status === "disabled" ? "有効にする" : "無効にする"}
          </Button>
          <Button size="sm" variant="danger" onClick={() => void remove()} disabled={busy} aria-label="削除" title="削除">
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {p.error && (
        <div className="mt-3 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span className="break-all">{p.error}</span>
        </div>
      )}

      {p.capabilities.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {p.capabilities.map((c) => {
            const info = CAP_LABEL[c] ?? { label: c };
            return (
              <span
                key={c}
                className={cx(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs",
                  info.warn
                    ? "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
                    : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
                )}
              >
                {info.warn && <AlertTriangle className="size-3" />}
                {info.label}
              </span>
            );
          })}
          {p.deniedCapabilities.map((c) => (
            <span key={`deny:${c}`} className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-400 line-through dark:bg-zinc-900">
              {(CAP_LABEL[c] ?? { label: c }).label}
            </span>
          ))}
        </div>
      )}

      {p.registered.httpPublic && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
          外部からログインなしでアクセスできる公開 URL（<code className="font-mono">/webhooks/plugins/{p.id}/*</code>）が有効です。
        </p>
      )}

      {regParts.length > 0 && <p className="mt-2 text-xs text-zinc-500">{regParts.join(" · ")}</p>}

      <AllowedBots p={p} />
      <PluginTools p={p} />

      {p.settings && p.settings.fields.length > 0 && (
        <div className="mt-3 border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white"
            onClick={() => setOpenSettings((v) => !v)}
          >
            <ChevronRight className={cx("size-3.5 transition-transform", openSettings && "rotate-90")} />
            <SlidersHorizontal className="size-3.5" />
            プラグイン設定
            {hasMissingSetting && <Badge tone="amber">未設定あり</Badge>}
          </button>
          {openSettings && <PluginSettingsForm key={JSON.stringify([p.settings.values, p.settings.secrets])} pluginId={p.id} settings={p.settings} />}
        </div>
      )}

      <div className="mt-3 border-t border-zinc-100 pt-2 dark:border-zinc-800/80">
        <div className="flex items-center gap-2">
          <button
            className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            onClick={toggleLogs}
          >
            <ChevronRight className={cx("size-3.5 transition-transform", openLogs && "rotate-90")} /> ログ
          </button>
          {openLogs && (
            <button
              className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              onClick={() => void loadLogs()}
              disabled={loadingLogs}
            >
              <RefreshCw className={cx("size-3", loadingLogs && "animate-spin")} /> 更新
            </button>
          )}
        </div>
        {openLogs && (
          <div className="mt-2 max-h-56 overflow-auto rounded-lg bg-zinc-50 p-2 font-mono text-xs text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
            {loadingLogs && !logs ? (
              <span className="text-zinc-400">読み込み中…</span>
            ) : !logs || logs.length === 0 ? (
              <span className="text-zinc-400">ログはありません</span>
            ) : (
              logs.map((l, i) => (
                <div key={i} className="whitespace-pre-wrap break-all">
                  <span className="text-zinc-400">{l.at.slice(11, 19)}</span>{" "}
                  <span className={l.level === "error" ? "text-red-600 dark:text-red-400" : l.level === "warn" ? "text-amber-600 dark:text-amber-400" : "text-zinc-500"}>
                    {l.level.toUpperCase()}
                  </span>{" "}
                  {l.message}
                  {l.data ? ` ${JSON.stringify(l.data)}` : ""}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function PluginsTab() {
  const { plugins } = useApp();

  return (
    <div className="space-y-4">
      <InstallPluginCard />

      <div className="rounded-xl bg-zinc-50 p-3.5 text-xs text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
        導入したプラグインは <code className="font-mono">{plugins.pluginsDir || "~/.karakuri/plugins"}</code> 配下にのみ展開され、即座に反映されます。手元で開発中のフォルダを直接参照したい場合は{" "}
        <code className="font-mono">{plugins.configPath || "~/.karakuri/plugins.json"}</code> からも登録できます。
      </div>

      {plugins.configError && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            <div className="font-medium">plugins.json を読み込めませんでした</div>
            <div className="mt-0.5 break-all">{plugins.configError}</div>
          </div>
        </div>
      )}

      {plugins.plugins.length === 0 ? (
        <p className="rounded-xl border border-dashed border-zinc-200 p-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
          導入済みのプラグインはまだありません。
        </p>
      ) : (
        <div className="space-y-3">
          {plugins.plugins.map((p) => (
            <PluginCard key={p.id} p={p} />
          ))}
        </div>
      )}
    </div>
  );
}
