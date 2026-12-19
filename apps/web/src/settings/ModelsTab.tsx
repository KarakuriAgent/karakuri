import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api, type ModelConfig } from "../lib/api";
import { useApp } from "../lib/store";
import { thinkingLabel, thinkingOptions } from "@karakuri/client";
import { Badge, Button, Card, Checkbox, EmptyState, Field, Input, Modal, numOrUndef, Select, Textarea } from "../components/ui";

export function ModelsTab() {
  const { models, providers, agents, reloadConfig, report } = useApp();
  const [editing, setEditing] = useState<ModelConfig | "new" | null>(null);
  const grouped = providers.map((p) => [p.id, models.filter((m) => m.providerId === p.id)] as const).filter(([, ms]) => ms.length);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")} disabled={providers.length === 0}>
          モデルを追加
        </Button>
      </div>
      {models.length === 0 && <EmptyState title="モデルがありません">プロバイダーの「モデル取得」から登録するか、手動で追加してください。</EmptyState>}
      {grouped.map(([pid, ms]) => (
        <Card key={pid} className="overflow-hidden">
          <div className="border-b border-zinc-200 bg-zinc-50 px-4 py-2 text-[13px] font-medium dark:border-zinc-800 dark:bg-zinc-900">{pid}</div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {ms.map((m) => {
              const users = agents.filter((a) => a.modelId === m.id);
              return (
                <div key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[13px]">{m.modelId}</div>
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      <Badge>ctx {m.contextWindow.toLocaleString()}</Badge>
                      <Badge>out {m.maxTokens.toLocaleString()}</Badge>
                      {m.reasoning && <Badge tone="blue">思考 {thinkingOptions(m).map((o) => thinkingLabel(m, o.value)).join(" / ")}</Badge>}
                      {m.input.includes("image") && <Badge>画像</Badge>}
                      {users.length > 0 && <Badge tone="green">{users.map((u) => u.name).join(", ")} が使用中</Badge>}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(m)} aria-label="編集" />
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 className="size-3.5" />}
                    aria-label="削除"
                    onClick={async () => {
                      if (!confirm(`モデル「${m.id}」を削除しますか？`)) return;
                      try {
                        await api.deleteModel(m.id);
                        await reloadConfig();
                      } catch (e) {
                        report(e);
                      }
                    }}
                  />
                </div>
              );
            })}
          </div>
        </Card>
      ))}
      {editing && <ModelForm initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ModelForm({ initial, onClose }: { initial?: ModelConfig; onClose(): void }) {
  const { providers, reloadConfig, toast, report } = useApp();
  const [providerId, setProviderId] = useState(initial?.providerId ?? providers[0]?.id ?? "");
  const [modelId, setModelId] = useState(initial?.modelId ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [ctx, setCtx] = useState(String(initial?.contextWindow ?? 200000));
  const [maxTok, setMaxTok] = useState(String(initial?.maxTokens ?? 8192));
  const [reasoning, setReasoning] = useState(initial?.reasoning ?? false);
  const [image, setImage] = useState(initial?.input.includes("image") ?? false);
  const [cost, setCost] = useState({
    input: String(initial?.cost?.input ?? ""),
    output: String(initial?.cost?.output ?? ""),
    cacheRead: String(initial?.cost?.cacheRead ?? ""),
    cacheWrite: String(initial?.cost?.cacheWrite ?? ""),
  });
  const [compat, setCompat] = useState(initial?.compat ? JSON.stringify(initial.compat, null, 2) : "");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      let c: Record<string, unknown> | undefined;
      if (compat.trim()) {
        try {
          c = JSON.parse(compat);
        } catch {
          throw new Error("compat は JSON で入力してください");
        }
      }
      const hasCost = Object.values(cost).some((v) => v.trim() !== "");
      const body = {
        providerId,
        modelId: modelId.trim(),
        name: name.trim() || undefined,
        contextWindow: Number(ctx),
        maxTokens: Number(maxTok),
        reasoning,
        // 対応を外したら、切り替え方の設定も消す（残すと対応ありに戻る）
        ...(initial?.thinking && !reasoning ? { thinking: null } : {}),
        input: (image ? ["text", "image"] : ["text"]) as ModelConfig["input"],
        compat: c,
        cost: hasCost
          ? { input: numOrUndef(cost.input) ?? 0, output: numOrUndef(cost.output) ?? 0, cacheRead: numOrUndef(cost.cacheRead) ?? 0, cacheWrite: numOrUndef(cost.cacheWrite) ?? 0 }
          : undefined,
      };
      if (initial) await api.updateModel(initial.id, body);
      else await api.createModel({ ...body, thinking: undefined });
      await reloadConfig();
      toast("保存しました", "success");
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? `モデルを編集: ${initial.id}` : "モデルを追加"}
      footer={
        <>
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!providerId || !modelId.trim() || !Number(ctx) || !Number(maxTok)} onClick={submit}>
            保存
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="プロバイダー">
          <Select value={providerId} onChange={(e) => setProviderId(e.target.value)} disabled={!!initial}>
            {providers.map((p) => (
              <option key={p.id}>{p.id}</option>
            ))}
          </Select>
        </Field>
        <Field label="表示名（任意）">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      <Field label="モデル ID" hint={initial ? undefined : `登録 ID は ${providerId || "provider"}/${modelId || "model"} になります`}>
        <Input value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder="claude-sonnet-5-5" className="font-mono" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="コンテキスト長">
          <Input inputMode="numeric" value={ctx} onChange={(e) => setCtx(e.target.value)} />
        </Field>
        <Field label="最大出力トークン">
          <Input inputMode="numeric" value={maxTok} onChange={(e) => setMaxTok(e.target.value)} />
        </Field>
      </div>
      <div className="flex gap-5">
        <Checkbox label="推論（thinking）対応" checked={reasoning} onChange={setReasoning} />
        <Checkbox label="画像入力" checked={image} onChange={setImage} />
      </div>
      <div>
        <div className="mb-1.5 text-[13px] font-medium text-zinc-700 dark:text-zinc-300">料金（USD / 100 万トークン・任意）</div>
        <div className="grid grid-cols-4 gap-2">
          {(["input", "output", "cacheRead", "cacheWrite"] as const).map((k) => (
            <Input key={k} inputMode="decimal" value={cost[k]} onChange={(e) => setCost({ ...cost, [k]: e.target.value })} placeholder={k} />
          ))}
        </div>
      </div>
      <Field label="compat（JSON・任意）" hint="pi-ai の互換設定。例: OpenAI 互換サーバーで推論形式を指定 {&quot;thinkingFormat&quot;: &quot;qwen&quot;}">
        <Textarea rows={3} value={compat} onChange={(e) => setCompat(e.target.value)} className="font-mono text-xs" />
      </Field>
    </Modal>
  );
}
