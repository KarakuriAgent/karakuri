import { useCallback, useEffect, useState } from "react";
import { Send, Trash2 } from "lucide-react";
import { api, type PushDeviceView } from "../lib/api";
import { disablePush, enablePush, pushSupport, savedDevice, type PushSupport } from "../lib/push";
import { useApp } from "../lib/store";
import { Button, Card, Checkbox } from "../components/ui";

const WHY: Record<Exclude<PushSupport, "ok">, string> = {
  insecure: "通知を使うには、https で開いてください。",
  "ios-home": "iPhone・iPad では、Safari の共有ボタンから「ホーム画面に追加」を選び、追加したアイコンから開くと使えます（iOS 16.4 以降）。",
  unsupported: "このブラウザは通知に対応していません。",
  denied: "ブラウザの設定で、このサイトの通知が拒否されています。許可に変えてから、開き直してください。",
};

const day = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { year: "numeric", month: "numeric", day: "numeric" });

/** この端末で通知を受け取るかと、受け取る端末の一覧 */
export function NotificationsCard() {
  const { toast, report } = useApp();
  const [devices, setDevices] = useState<PushDeviceView[]>([]);
  const [busy, setBusy] = useState(false);
  const [support, setSupport] = useState(pushSupport);
  const reload = useCallback(async () => setDevices((await api.push()).devices), []);
  useEffect(() => void reload().catch(report), [reload, report]);

  const mine = savedDevice()?.id;
  const on = devices.some((d) => d.id === mine);

  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      setSupport(pushSupport());
      await reload().catch(() => {});
      setBusy(false);
    }
  };
  const toggle = run(async () => {
    if (on) return disablePush();
    await enablePush();
    toast("この端末で通知を受け取ります", "success");
  });

  return (
    <Card className="p-5">
      <h2 className="mb-1 font-medium">通知</h2>
      <p className="mb-4 text-sm text-zinc-500">画面を閉じていても、返信・失敗・承認待ちを知らせます。Bot ごとのオン・オフは、Bot の編集画面で選べます。</p>
      <Checkbox label="この端末で受け取る" checked={on} disabled={busy || (!on && support !== "ok")} onChange={() => void toggle()} />
      {support !== "ok" && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">{WHY[support]}</p>}
      {devices.length > 0 && (
        <ul className="mt-4 divide-y divide-zinc-200 border-t border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center gap-2 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate">{d.label}</p>
                <p className="text-xs text-zinc-500">
                  {d.id === mine && "この端末 · "}
                  {day(d.createdAt)} に登録
                </p>
                {d.lastError && (
                  <p className="text-xs [overflow-wrap:anywhere] text-red-600 dark:text-red-400">
                    {day(d.lastError.at)} に送れませんでした：{d.lastError.message}
                  </p>
                )}
              </div>
              <Button
                size="sm"
                icon={<Send className="size-3.5" />}
                disabled={busy}
                onClick={run(async () => {
                  const r = await api.testPushDevice(d.id);
                  if (!r.ok) throw new Error(`送れませんでした：${r.error}`);
                  toast("送りました。届かないときは、端末の側の通知の設定を確認してください");
                })}
              >
                試しに送る
              </Button>
              <Button
                size="sm"
                variant="danger"
                icon={<Trash2 className="size-3.5" />}
                aria-label={`${d.label} を削除`}
                disabled={busy}
                onClick={run(async () => {
                  if (d.id === mine) return disablePush();
                  if (confirm(`「${d.label}」に通知を送るのをやめますか？`)) await api.deletePushDevice(d.id);
                })}
              />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
