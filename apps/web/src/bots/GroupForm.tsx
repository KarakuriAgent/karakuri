import { useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { api, MAIN_GROUP_ID, type BotGroup } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Field, Input, Modal, Select } from "../components/ui";

export function GroupForm({ initial, onClose, onSaved, onDeleted }: { initial?: BotGroup; onClose(): void; onSaved?(g: BotGroup): void; onDeleted?(): void }) {
  const { groups, bots, reloadConfig, report } = useApp();
  const [name, setName] = useState(initial?.name ?? "");
  const [lead, setLead] = useState(initial?.leadBotId ?? "");
  const [busy, setBusy] = useState(false);
  const index = groups.findIndex((g) => g.id === initial?.id);
  const members = bots.filter((b) => b.groupId === initial?.id);
  const canLead = !!initial && initial.id !== MAIN_GROUP_ID;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const g = initial ? await api.updateGroup(initial.id, { name: name.trim(), ...(canLead ? { leadBotId: lead || null } : {}) }) : await api.createGroup(name.trim());
      await reloadConfig();
      onSaved?.(g);
      onClose();
    });
  const move = (by: number) =>
    run(async () => {
      const next = [...groups];
      next.splice(index + by, 0, ...next.splice(index, 1));
      for (const [order, g] of next.entries()) if (g.order !== order) await api.updateGroup(g.id, { order });
      await reloadConfig();
    });
  const remove = () =>
    run(async () => {
      if (!confirm(`グループ「${initial!.name}」を削除しますか？`)) return;
      await api.deleteGroup(initial!.id);
      onDeleted?.();
      await reloadConfig();
      onClose();
    });

  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? "グループを編集" : "グループを作成"}
      footer={
        <>
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void save()}>
            {initial ? "保存" : "作成"}
          </Button>
        </>
      }
    >
      <Field label="グループの名前" hint={initial ? undefined : "Bot がやりとりできるのは、同じグループの Bot だけです"}>
        <Input autoFocus maxLength={50} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && name.trim() && !busy && void save()} placeholder="開発" />
      </Field>
      {canLead && (
        <Field label="代表の Bot（任意）" hint="左メニューの上に、メインの Bot と並べて出します">
          <Select value={lead} onChange={(e) => setLead(e.target.value)}>
            <option value="">なし</option>
            {members.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {initial && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" icon={<ArrowUp className="size-3.5" />} disabled={busy || index <= 0} onClick={() => void move(-1)}>
            上へ
          </Button>
          <Button size="sm" icon={<ArrowDown className="size-3.5" />} disabled={busy || index >= groups.length - 1} onClick={() => void move(1)}>
            下へ
          </Button>
          <div className="flex-1" />
          {initial.id !== MAIN_GROUP_ID && (
            <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} disabled={busy || members.length > 0} onClick={() => void remove()}>
              削除
            </Button>
          )}
          {initial.id !== MAIN_GROUP_ID && members.length > 0 && <p className="w-full text-right text-xs text-zinc-500">削除するには、先に中の Bot を移動するか削除してください</p>}
        </div>
      )}
    </Modal>
  );
}
