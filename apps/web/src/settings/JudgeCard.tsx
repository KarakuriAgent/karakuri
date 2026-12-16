import { useState } from "react";
import { api, type AgentProfile } from "../lib/api";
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
        <p className="mt-1 text-sm text-zinc-500">「自動」にした道具は、会話とは別の AI が、使う直前に許可か拒否を決めます。迷ったときや失敗したときは拒否します。ここはすべての Bot に共通の設定で、Bot ごとの設定は Bot の編集画面で足せます。</p>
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

type Judge = NonNullable<AgentProfile["approvalJudge"]>;
const COMMON = "";
/** モデルの ID に使えない文字を入れて、重ならないようにする */
const SAME = "(same)";

/** 自動判定のうち、このエージェントだけの設定。共通の設定に重ねる */
export function AgentJudge({ value, onChange, agentModelId }: { value: Judge; onChange(v: Judge): void; agentModelId: string }) {
  const { settings, models } = useApp();
  const common = settings.approvalJudge;
  const selected = value.modelId === undefined ? COMMON : (value.modelId ?? SAME);
  const effective = (value.modelId === undefined ? common?.modelId : value.modelId) ?? agentModelId;
  const lost = !models.some((m) => m.id === effective);
  const setModel = (v: string) => {
    const { modelId: _old, ...rest } = value;
    onChange(v === COMMON ? rest : { ...rest, modelId: v === SAME ? null : v });
  };

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">自動判定</h3>
        <p className="mt-1 text-xs text-zinc-500">「自動」にした道具を使う直前の判定です。設定の「道具」にある共通の設定に、ここでの設定を重ねます。</p>
      </div>
      <Field label="判定に使うモデル" hint={effective !== agentModelId ? "道具の引数と、ユーザーの直近の発言が、このモデルの提供元に送られます" : undefined}>
        <Select value={selected} onChange={(e) => setModel(e.target.value)}>
          <option value={COMMON}>共通に合わせる（{common?.modelId ?? "Bot と同じモデル"}）</option>
          <option value={SAME}>この Bot と同じモデル</option>
          {value.modelId && lost && <option value={value.modelId}>{value.modelId}（削除済み）</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </Select>
      </Field>
      {lost && effective && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">判定に使うモデルは削除されています。選び直すまで、「自動」の道具はすべて拒否されます。</p>}
      <Field label="この Bot だけの判断の目安（任意）" hint="共通の目安と両方を使います。食い違うときは、こちらを優先します">
        <Textarea rows={3} maxLength={4000} value={value.guide ?? ""} onChange={(e) => onChange({ ...value, guide: e.target.value })} placeholder="ページの読み取りは自由。メールの送信は拒否" />
      </Field>
      {common?.guide && (
        <div className="rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-500 dark:bg-zinc-900">
          <span className="font-medium">共通の目安</span>
          <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{common.guide}</p>
        </div>
      )}
    </section>
  );
}
