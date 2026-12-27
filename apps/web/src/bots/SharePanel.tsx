import { useState } from "react";
import { MAIN_GROUP_ID, shareTargets, type ShareView } from "@karakuri/client";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Checkbox, Field, Modal, Select } from "../components/ui";

/** 共有の相手と権限を変える・共有を終える */
export function SharePanel({ share, onDone, onClose }: { share: ShareView; onDone(ended: boolean): void; onClose(): void }) {
  const { bots, groups, settings, report } = useApp();
  const main = share.groupId === MAIN_GROUP_ID ? settings.mainBotId : groups.find((g) => g.id === share.groupId)?.leadBotId;
  const targets = shareTargets(share, bots, main);
  const [all, setAll] = useState(share.to === null);
  const [to, setTo] = useState(share.to ?? []);
  const [access, setAccess] = useState(share.access);
  const [busy, setBusy] = useState(false);
  // メインの Bot だけに渡した共有は、選べる相手がいないので、今の相手のまま残す
  const picked = to.filter((id) => id === main || targets.some((b) => b.id === id));

  const act = async (fn: () => Promise<unknown>, ended = false) => {
    setBusy(true);
    try {
      await fn();
      onDone(ended);
    } catch (e) {
      report(e);
      setBusy(false);
    }
  };
  const save = () => act(() => api.updateShare(share.groupId, share.id, { to: all ? null : picked, access }));
  const toggle = (id: string, on: boolean) => setTo((xs) => (on ? [...xs, id] : xs.filter((x) => x !== id)));
  const end = () => {
    if (confirm(`「${share.folder}」の共有を終えますか？\n共有フォルダのコピーを消します。元のファイルは残ります。`)) void act(() => api.endShare(share.groupId, share.id), true);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`「${share.folder}」の共有`}
      footer={
        <>
          <Button variant="danger" className="mr-auto" disabled={busy} onClick={end}>
            共有を終える
          </Button>
          <Button onClick={onClose}>やめる</Button>
          <Button variant="primary" loading={busy} disabled={!all && !picked.length} onClick={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <p className="text-sm text-zinc-500">{bots.find((b) => b.id === share.ownerId)?.name ?? share.ownerId} が共有しました。共有した Bot とメインの Bot は、いつでも読み書きできます。</p>
      <div className="space-y-2">
        <Checkbox label="グループの全員" checked={all} onChange={setAll} />
        {!all && targets.map((b) => <Checkbox key={b.id} label={b.name} checked={to.includes(b.id)} onChange={(on) => toggle(b.id, on)} />)}
      </div>
      <Field label="相手の権限">
        <Select value={access} onChange={(e) => setAccess(e.target.value as ShareView["access"])}>
          <option value="read">読むだけ</option>
          <option value="write">読み書き（削除もできる）</option>
        </Select>
      </Field>
    </Modal>
  );
}
