import { useCallback, useEffect, useId, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api, type BotView, type SubscriptionView } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Checkbox, Field, Input, Modal, Select, Textarea } from "../components/ui";

/** 中身を読む道具。見張るサーバーで、これを選んでいる必要がある */
export const WATCH_TOOL = "mcp_read_resource";
const POLL_MS = 5_000;

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

function Status({ s }: { s: SubscriptionView }) {
  if (!s.enabled) return <Badge>停止中</Badge>;
  if (s.status?.state === "watching") return <Badge tone="green">見張り中</Badge>;
  return <Badge tone={s.status?.error ? "red" : "amber"}>{s.status?.state === "off" ? "見張れません" : "つないでいます"}</Badge>;
}

function SubscriptionForm({ bot, initial, onDone }: { bot: BotView; initial?: SubscriptionView; onDone(saved: boolean): void }) {
  const { toolProviders, report } = useApp();
  const usable = toolProviders.filter((p) => p.enabled && bot.tools.some((b) => b.providerId === p.id && b.include.includes(WATCH_TOOL)));
  const [providerId, setProviderId] = useState(initial?.providerId ?? usable[0]?.id ?? "");
  const [uri, setUri] = useState(initial?.uri ?? "");
  const [instruction, setInstruction] = useState(initial?.instruction ?? "");
  const [found, setFound] = useState<{ uri: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const listId = useId();

  // 候補が取れなくても、URI を直接書ける
  useEffect(() => {
    let live = true;
    setFound([]);
    if (providerId) api.toolResources(providerId).then((r) => live && setFound(r), () => {});
    return () => void (live = false);
  }, [providerId]);

  if (!initial && !usable.length) return <p className="text-sm text-zinc-500">先に「Bot を編集」の「道具」で、見張りたいサーバーの「リソースの読み取り」を選んでください。</p>;

  const save = async () => {
    setBusy(true);
    const body = { uri: uri.trim(), instruction: instruction.trim() };
    try {
      await (initial ? api.updateSubscription(bot.id, initial.id, body) : api.addSubscription(bot.id, { providerId, ...body }));
      onDone(true);
    } catch (e) {
      report(e);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {!initial && (
        <Field label="サーバー">
          <Select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {usable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="見張るリソースの URI">
        <Input list={listId} value={uri} maxLength={1000} onChange={(e) => setUri(e.target.value)} placeholder="file:///notes/todo.md" />
        <datalist id={listId}>
          {found.map((r) => (
            <option key={r.uri} value={r.uri}>
              {r.name}
            </option>
          ))}
        </datalist>
      </Field>
      <Field label="変わったらどうするか">
        <Textarea rows={3} value={instruction} maxLength={4000} onChange={(e) => setInstruction(e.target.value)} placeholder="例: 中身を読んで、増えた予定を教えて" />
      </Field>
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={() => onDone(false)}>
          キャンセル
        </Button>
        <Button size="sm" variant="primary" loading={busy} disabled={!uri.trim() || !instruction.trim()} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}

export function SubscriptionsPanel({ bot, onClose }: { bot: BotView; onClose(): void }) {
  const { toolProviders, report } = useApp();
  const [items, setItems] = useState<SubscriptionView[]>();
  const [editing, setEditing] = useState<string | null>(null);

  const reload = useCallback(() => api.subscriptions(bot.id).then(setItems), [bot.id]);
  // つながったかどうかは、後から変わる
  useEffect(() => {
    reload().catch(report);
    const t = setInterval(() => void reload().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [reload, report]);

  const act = (fn: () => Promise<unknown>) => void fn().then(reload).catch(report);
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) void reload().catch(report);
  };

  return (
    <Modal open wide onClose={onClose} title={`${bot.name} の変更の見張り`}>
      <p className="text-sm text-zinc-500">MCP サーバーのリソースが変わったら、書いておいた指示で Bot が動きます。1 つにつき 1 時間に 20 回までです。</p>
      {editing === "new" ? (
        <SubscriptionForm bot={bot} onDone={done} />
      ) : (
        <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEditing("new")}>
          追加
        </Button>
      )}
      <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {items?.map((s) => (
          <li key={s.id} className="p-3">
            {editing === s.id ? (
              <SubscriptionForm bot={bot} initial={s} onDone={done} />
            ) : (
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{toolProviders.find((p) => p.id === s.providerId)?.name ?? s.providerId}</span>
                    <Status s={s} />
                  </div>
                  <p className="font-mono text-xs text-zinc-500 [overflow-wrap:anywhere]">{s.uri}</p>
                  <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{s.instruction}</p>
                  {s.status?.error && <p className="text-xs text-red-600 [overflow-wrap:anywhere] dark:text-red-400">{s.status.error}</p>}
                  {s.status?.state === "watching" && s.status.at && (
                    <p className="text-xs text-zinc-500">
                      {when(s.status.at)} から見張っています{s.status.lostAt && `（その前に切れたのは ${when(s.status.lostAt)}）`}。つながっていない間の変更は届きません
                    </p>
                  )}
                  <Checkbox label="見張る" checked={s.enabled} onChange={(enabled) => act(() => api.updateSubscription(bot.id, s.id, { enabled }))} />
                </div>
                <Button size="sm" variant="ghost" aria-label="編集" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(s.id)} />
                <Button size="sm" variant="danger" aria-label="削除" icon={<Trash2 className="size-3.5" />} onClick={() => confirm("この見張りを削除しますか？") && act(() => api.deleteSubscription(bot.id, s.id))} />
              </div>
            )}
          </li>
        ))}
        {items?.length === 0 && <li className="px-3 py-6 text-center text-sm text-zinc-500">まだありません</li>}
      </ul>
    </Modal>
  );
}
