import { LogOut } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Card, Field, Select } from "../components/ui";

export function GeneralTab() {
  const { settings, agents, me, reloadConfig, toast, report } = useApp();
  return (
    <div className="space-y-6">
      <Card className="p-5">
        <h2 className="mb-4 font-medium">チャット</h2>
        <Field label="既定のエージェント" hint="新しいチャットで最初に選ばれるエージェントです">
          <Select
            value={settings.defaultAgentId ?? ""}
            onChange={async (e) => {
              try {
                await api.updateSettings({ defaultAgentId: e.target.value || undefined });
                await reloadConfig();
                toast("保存しました", "success");
              } catch (err) {
                report(err);
              }
            }}
            className="max-w-sm"
          >
            {!settings.defaultAgentId && <option value="">（未設定）</option>}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}（{a.id}）
              </option>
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
