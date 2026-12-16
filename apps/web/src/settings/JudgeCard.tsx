import { useState } from "react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Card, Field, Select, Textarea } from "../components/ui";

/** 「自動」にした道具を判定する AI */
export function JudgeCard() {
  const { settings, models, reloadConfig, toast, report } = useApp();
  const saved = settings.approvalJudge;
  const [modelId, setModelId] = useState(saved?.modelId ?? "");
  const [guide, setGuide] = useState(saved?.guide ?? "");
  const [busy, setBusy] = useState(false);
  const lost = !!modelId && !models.some((m) => m.id === modelId);
  const dirty = modelId !== (saved?.modelId ?? "") || guide.trim() !== (saved?.guide ?? "");

  const save = async () => {
    setBusy(true);
    try {
      await api.updateSettings({ approvalJudge: modelId || guide.trim() ? { ...(modelId ? { modelId } : {}), ...(guide.trim() ? { guide: guide.trim() } : {}) } : null });
      await reloadConfig();
      toast("保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-4 p-4">
      <div>
        <h2 className="font-medium">自動判定</h2>
        <p className="mt-1 text-sm text-zinc-500">「自動」にした道具は、会話とは別の AI が、使う直前に許可か拒否を決めます。迷ったときや失敗したときは拒否します。</p>
      </div>
      <Field label="判定に使うモデル" hint={modelId ? "道具の引数と、ユーザーの直近の発言が、このモデルの提供元に送られます" : "送り先は増えませんが、小さいモデルでは判断を間違えやすくなります"}>
        <Select value={modelId} onChange={(e) => setModelId(e.target.value)} className="max-w-sm">
          <option value="">Bot と同じモデル</option>
          {lost && <option value={modelId}>{modelId}（削除済み）</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </Select>
      </Field>
      {lost && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">このモデルは削除されています。選び直すまで、「自動」の道具はすべて拒否されます。</p>}
      <Field label="判断の目安（任意）">
        <Textarea rows={3} maxLength={4000} value={guide} onChange={(e) => setGuide(e.target.value)} placeholder="自分だけの予定の追加は許可。ほかの人を招待するものは拒否" />
      </Field>
      <div className="flex justify-end">
        <Button variant="primary" size="sm" loading={busy} disabled={!dirty} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </Card>
  );
}
