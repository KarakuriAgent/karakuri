import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, LogOut, Trash2 } from "lucide-react";
import { api, type ApiTokenView } from "../lib/api";
import { useApp } from "../lib/store";
import { disablePush } from "../lib/push";
import { Button, Card, Field, Input, Select } from "../components/ui";
import { NotificationsCard } from "./NotificationsCard";

function ApiTokensCard() {
  const { toast, report } = useApp();
  const [tokens, setTokens] = useState<ApiTokenView[]>([]);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    try {
      const r = await api.tokens();
      setTokens(r.tokens);
    } catch (e) {
      report(e);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const create = async () => {
    if (!label.trim()) return;
    setCreating(true);
    try {
      const r = await api.createToken(label.trim());
      setIssued(r.token);
      setLabel("");
      setTokens((cur) => [r.item, ...cur]);
      toast("API トークンを発行しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setCreating(false);
    }
  };

  const remove = async (t: ApiTokenView) => {
    if (!confirm(`トークン「${t.label}」を無効化しますか？\nこのトークンを使っている端末は接続できなくなります。`)) return;
    try {
      await api.deleteToken(t.id);
      setTokens((cur) => cur.filter((x) => x.id !== t.id));
      toast("トークンを削除しました", "success");
    } catch (e) {
      report(e);
    }
  };

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="font-medium">個人用 API トークン</h2>
        <p className="mt-0.5 text-xs text-zinc-500">
          モバイル音声アシスタントアプリや常駐ブリッジから Bearer 認証で接続するためのトークンです
        </p>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Field label="端末・用途の名前" className="flex-1">
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Android (Pixel / Even G2)"
            onKeyDown={(e) => e.key === "Enter" && void create()}
          />
        </Field>
        <Button icon={<KeyRound className="size-4" />} loading={creating} disabled={!label.trim()} onClick={() => void create()}>
          トークンを発行
        </Button>
      </div>

      {issued && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3.5 text-sm dark:border-emerald-800 dark:bg-emerald-950/40">
          <p className="text-xs font-medium text-emerald-800 dark:text-emerald-300">
            このトークンは一度だけ表示されます。アプリの設定に貼り付けて保管してください。
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-white px-3 py-1.5 font-mono text-xs select-all dark:bg-zinc-900">
              {issued}
            </code>
            <Button
              size="sm"
              icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              onClick={async () => {
                await navigator.clipboard.writeText(issued);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
            >
              {copied ? "コピー済み" : "コピー"}
            </Button>
          </div>
        </div>
      )}

      {tokens.length > 0 && (
        <div className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {tokens.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="truncate font-medium">{t.label}</p>
                <p className="text-xs text-zinc-500">
                  発行: {new Date(t.createdAt).toLocaleDateString("ja-JP")}
                  {t.lastUsedAt && ` · 最終利用: ${new Date(t.lastUsedAt).toLocaleString("ja-JP")}`}
                </p>
              </div>
              <Button variant="danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => void remove(t)}>
                削除
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function GeneralTab() {
  const { settings, me, reloadConfig, toast, report } = useApp();
  const zones = [...new Set([...(settings.timezone ? [settings.timezone] : []), ...Intl.supportedValuesOf("timeZone"), "UTC"])].sort();
  return (
    <div className="space-y-6">
      <Card className="p-5">
        <h2 className="mb-4 font-medium">日時</h2>
        <Field label="タイムゾーン" hint="モデルに伝えるメッセージの受信日時に使います">
          <Select
            value={settings.timezone ?? ""}
            onChange={async (e) => {
              try {
                await api.updateSettings({ timezone: e.target.value });
                await reloadConfig();
                toast("保存しました", "success");
              } catch (err) {
                report(err);
              }
            }}
            className="max-w-sm"
          >
            {zones.map((z) => (
              <option key={z}>{z}</option>
            ))}
          </Select>
        </Field>
      </Card>

      <NotificationsCard />

      <ApiTokensCard />

      <Card className="p-5">
        <h2 className="mb-4 font-medium">アカウント</h2>
        <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
          <dt className="text-zinc-500">メール</dt>
          <dd>{me?.email ?? "-"}</dd>
          <dt className="text-zinc-500">名前</dt>
          <dd>{me?.name ?? "-"}</dd>
          <dt className="text-zinc-500">認証</dt>
          <dd>SaaS OIDC（{me?.via === "bearer" ? "Bearer" : "セッション"}）</dd>
        </dl>
        <Button
          className="mt-5"
          icon={<LogOut className="size-4" />}
          onClick={async () => {
            try {
              await disablePush().catch(() => {}); // 消せなくても、ログアウトは続ける
              await api.logout();
              location.href = "/auth/logged-out";
            } catch (e) {
              report(e);
            }
          }}
        >
          ログアウト
        </Button>
      </Card>
    </div>
  );
}
