// Web の bots/GroupForm.tsx を移したもの
import { useState } from "react";
import { View } from "react-native";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react-native";
import { MAIN_GROUP_ID, type BotGroup } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, confirmAsk, Field, Hint, Input, Modal, Select } from "../ui/kit";

export function GroupForm({ initial, onClose, onSaved, onDeleted }: { initial?: BotGroup; onClose(): void; onSaved?(g: BotGroup): void; onDeleted?(): void }) {
  const { api } = useClient();
  const { groups: unordered, bots, reloadConfig, report } = useApp();
  const groups = [...unordered].sort((a, b) => a.order - b.order);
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
      if (!(await confirmAsk(`グループ「${initial!.name}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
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
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onPress={() => void save()}>
            {initial ? "保存" : "作成"}
          </Button>
        </>
      }
    >
      <Field label="グループの名前" hint={initial ? undefined : "Bot がやりとりできるのは、同じグループの Bot だけです"}>
        <Input autoFocus maxLength={50} value={name} onChangeText={setName} onSubmitEditing={() => name.trim() && !busy && void save()} placeholder="開発" returnKeyType="done" />
      </Field>
      {canLead && (
        <Field label="代表の Bot（任意）" hint="左メニューの上に、メインの Bot と並べて出します">
          <Select title="代表の Bot" value={lead} onChange={setLead} options={[{ value: "", label: "なし" }, ...members.map((b) => ({ value: b.id, label: b.name }))]} />
        </Field>
      )}
      {initial && (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button size="sm" icon={ArrowUp} disabled={busy || index <= 0} onPress={() => void move(-1)}>
              上へ
            </Button>
            <Button size="sm" icon={ArrowDown} disabled={busy || index >= groups.length - 1} onPress={() => void move(1)}>
              下へ
            </Button>
            <View style={{ flex: 1 }} />
            {initial.id !== MAIN_GROUP_ID && (
              <Button size="sm" variant="danger" icon={Trash2} disabled={busy || members.length > 0} onPress={() => void remove()}>
                削除
              </Button>
            )}
          </View>
          {initial.id !== MAIN_GROUP_ID && members.length > 0 && <Hint small style={{ textAlign: "right" }}>削除するには、先に中の Bot を移動するか削除してください</Hint>}
        </View>
      )}
    </Modal>
  );
}
