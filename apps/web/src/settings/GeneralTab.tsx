import { LogOut } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Card, Field, Select } from "../components/ui";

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
