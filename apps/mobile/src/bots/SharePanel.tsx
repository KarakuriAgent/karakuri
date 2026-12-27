// Web の bots/SharePanel.tsx を移したもの。共有の相手と権限を変える・共有を終える
import { useState } from "react";
import { View } from "react-native";
import { MAIN_GROUP_ID, shareTargets, type ShareView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Checkbox, confirmAsk, Field, Hint, Modal, Select } from "../ui/kit";

export function SharePanel({ share, onDone, onClose }: { share: ShareView; onDone(): void; onClose(): void }) {
  const { api } = useClient();
  const { bots, groups, settings, report } = useApp();
  const main = share.groupId === MAIN_GROUP_ID ? settings.mainBotId : groups.find((g) => g.id === share.groupId)?.leadBotId;
  const targets = shareTargets(share, bots, main);
  const [all, setAll] = useState(share.to === null);
  const [to, setTo] = useState(share.to ?? []);
  const [access, setAccess] = useState(share.access);
  const [busy, setBusy] = useState(false);
  // メインの Bot だけに渡した共有は、選べる相手がいないので、今の相手のまま残す
  const picked = to.filter((id) => id === main || targets.some((b) => b.id === id));

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onDone();
    } catch (e) {
      report(e);
      setBusy(false);
    }
  };
  const save = () => act(() => api.updateShare(share.groupId, share.id, { to: all ? null : picked, access }));
  const toggle = (id: string, on: boolean) => setTo((xs) => (on ? [...xs, id] : xs.filter((x) => x !== id)));
  const end = async () => {
    if (await confirmAsk(`「${share.folder}」の共有を終えますか？\n共有フォルダのコピーを消します。元のファイルは残ります。`, { ok: "終える", destructive: true })) await act(() => api.endShare(share.groupId, share.id));
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`「${share.folder}」の共有`}
      footer={
        <>
          <Button variant="danger" disabled={busy} onPress={() => void end()}>
            共有を終える
          </Button>
          <Button variant="primary" loading={busy} disabled={!all && !picked.length} onPress={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <Hint>{bots.find((b) => b.id === share.ownerId)?.name ?? share.ownerId} が共有しました。共有した Bot とメインの Bot は、いつでも読み書きできます。</Hint>
      <View style={{ gap: 8 }}>
        <Checkbox label="グループの全員" checked={all} onChange={setAll} />
        {all ? null : targets.map((b) => <Checkbox key={b.id} label={b.name} checked={to.includes(b.id)} onChange={(on) => toggle(b.id, on)} />)}
      </View>
      <Field label="相手の権限">
        <Select<ShareView["access"]>
          value={access}
          onChange={setAccess}
          options={[
            { value: "read", label: "読むだけ" },
            { value: "write", label: "読み書き（削除もできる）" },
          ]}
        />
      </Field>
    </Modal>
  );
}
