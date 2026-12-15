import { useState } from "react";
import { Pencil, Plus, Star, Trash2 } from "lucide-react";
import { api, type AgentProfile } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Card, EmptyState, Field, Input, Modal, numOrUndef, Select, Textarea } from "../components/ui";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

export function AgentsTab() {
  const { agents, models, settings, reloadConfig, toast, report } = useApp();
  const [editing, setEditing] = useState<AgentProfile | "new" | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")} disabled={models.length === 0}>
          エージェントを作成
        </Button>
      </div>
      {agents.length === 0 && <EmptyState title="エージェントがありません">{models.length === 0 ? "先にモデルを登録してください。" : "「エージェントを作成」から追加してください。"}</EmptyState>}
      <div className="grid gap-3 sm:grid-cols-2">
        {agents.map((a) => {
          const isDefault = settings.defaultAgentId === a.id;
          return (
            <Card key={a.id} className="flex flex-col p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{a.name}</span>
                    {isDefault && <Badge tone="green">既定</Badge>}
                  </div>
                  <div className="mt-0.5 font-mono text-xs text-zinc-500">{a.id}</div>
                </div>
                <div className="flex shrink-0">
                  {!isDefault && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Star className="size-3.5" />}
                      title="既定にする"
                      onClick={async () => {
                        try {
                          await api.updateSettings({ defaultAgentId: a.id });
                          await reloadConfig();
                          toast(`${a.name} を既定にしました`, "success");
                        } catch (e) {
                          report(e);
                        }
                      }}
                    />
                  )}
                  <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(a)} aria-label="編集" />
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 className="size-3.5" />}
                    aria-label="削除"
                    onClick={async () => {
                      if (!confirm(`エージェント「${a.name}」を削除しますか？`)) return;
                      try {
                        await api.deleteAgent(a.id);
                        await reloadConfig();
                      } catch (e) {
                        report(e);
                      }
                    }}
                  />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                <Badge>{a.modelId}</Badge>
                {a.thinkingLevel !== "off" && <Badge tone="blue">thinking: {a.thinkingLevel}</Badge>}
                {a.params?.temperature !== undefined && <Badge>temp {a.params.temperature}</Badge>}
              </div>
              {a.systemPrompt && <p className="mt-3 line-clamp-3 text-sm whitespace-pre-wrap text-zinc-500">{a.systemPrompt}</p>}
            </Card>
          );
        })}
      </div>
      {editing && <AgentForm initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AgentForm({ initial, onClose }: { initial?: AgentProfile; onClose(): void }) {
  const { models, reloadConfig, toast, report } = useApp();
  const [id, setId] = useState(initial?.id ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [modelId, setModelId] = useState(initial?.modelId ?? models[0]?.id ?? "");
  const [thinking, setThinking] = useState<AgentProfile["thinkingLevel"]>(initial?.thinkingLevel ?? "off");
  const [prompt, setPrompt] = useState(initial?.systemPrompt ?? "");
  const [temp, setTemp] = useState(String(initial?.params?.temperature ?? ""));
  const [maxTok, setMaxTok] = useState(String(initial?.params?.maxTokens ?? ""));
  const [busy, setBusy] = useState(false);
  const model = models.find((m) => m.id === modelId);

  const submit = async () => {
    setBusy(true);
    try {
      const params = { temperature: numOrUndef(temp), maxTokens: numOrUndef(maxTok) };
      const body: Partial<AgentProfile> = {
        name: name.trim(),
        modelId,
        thinkingLevel: model?.reasoning ? thinking : "off",
        systemPrompt: prompt,
        params: params.temperature === undefined && params.maxTokens === undefined ? undefined : params,
        tools: initial?.tools ?? [],
        skills: initial?.skills ?? [],
      };
      if (initial) await api.updateAgent(initial.id, body);
      else await api.createAgent({ ...body, id: id.trim() });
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
      wide
      onClose={onClose}
      title={initial ? `エージェントを編集: ${initial.name}` : "エージェントを作成"}
      footer={
        <>
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim() || !modelId || (!initial && !id.trim())} onClick={submit}>
            保存
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="名前">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="アシスタント" />
        </Field>
        <Field label="ID" hint={initial ? "作成後は変更できません" : "英数字と . _ : / -"}>
          <Input value={id} onChange={(e) => setId(e.target.value)} disabled={!!initial} placeholder="assistant" className="font-mono" />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="モデル">
          <Select value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="思考レベル" hint={model?.reasoning ? undefined : "このモデルは推論に対応していません（モデル設定で変更可）"}>
          <Select value={model?.reasoning ? thinking : "off"} onChange={(e) => setThinking(e.target.value as AgentProfile["thinkingLevel"])} disabled={!model?.reasoning}>
            {LEVELS.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="システムプロンプト">
        <Textarea rows={10} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="あなたは丁寧なアシスタントです。" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="temperature（任意）" hint="空ならモデルの既定値">
          <Input inputMode="decimal" value={temp} onChange={(e) => setTemp(e.target.value)} placeholder="0.7" />
        </Field>
        <Field label="最大出力トークン（任意）" hint="空ならモデルの上限">
          <Input inputMode="numeric" value={maxTok} onChange={(e) => setMaxTok(e.target.value)} />
        </Field>
      </div>
      <div className="rounded-lg border border-dashed border-zinc-300 px-3 py-2.5 text-sm text-zinc-500 dark:border-zinc-700">ツール（MCP）とスキルは今後のバージョンで設定できるようになります。</div>
    </Modal>
  );
}
