import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { api, type AgentProfile } from "../lib/api";
import { useApp } from "../lib/store";
import { closestLevel, thinkingLabel } from "@karakuri/client";
import { Badge, Button, Card, EmptyState } from "../components/ui";
import { AgentForm } from "./AgentForm";

export function AgentsTab() {
  const { agents, groups, models, settings, reloadConfig, report } = useApp();
  const [editing, setEditing] = useState<AgentProfile | AgentProfile["kind"] | null>(null);

  return (
    <div className="space-y-4">
      {/* チャット用は 1 体だけ。いなければ作れるようにする */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!settings.defaultAgentId && (
          <Button icon={<Plus className="size-4" />} onClick={() => setEditing("chat")} disabled={models.length === 0}>
            チャット用を作成
          </Button>
        )}
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("bot")} disabled={models.length === 0}>
          Bot を作成
        </Button>
      </div>
      {agents.length === 0 && <EmptyState title="エージェントがありません">{models.length === 0 ? "先にモデルを登録してください。" : "右上のボタンから作成してください。"}</EmptyState>}
      <div className="grid gap-3 sm:grid-cols-2">
        {agents.map((a) => {
          const isChat = a.kind === "chat";
          const model = models.find((m) => m.id === a.modelId);
          const level = closestLevel(model, a.thinkingLevel);
          return (
            <Card key={a.id} className="flex flex-col p-4">
              <div className="flex items-start justify-between gap-2">
                <Avatar agent={a} className="size-10" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{a.name}</span>
                    <Badge tone={isChat ? "green" : "zinc"}>{isChat ? "チャット用" : `Bot · ${groups.find((g) => g.id === a.groupId)?.name ?? ""}`}</Badge>
                    {(a.id === settings.mainBotId || groups.some((g) => g.leadBotId === a.id)) && <Badge tone="amber">メイン</Badge>}
                  </div>
                  <div className="mt-0.5 font-mono text-xs text-zinc-500">{a.id}</div>
                </div>
                <div className="flex shrink-0">
                  <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(a)} aria-label="編集" />
                  {!isChat && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon={<Trash2 className="size-3.5" />}
                      aria-label="削除"
                      onClick={async () => {
                        if (!confirm(`「${a.name}」を削除しますか？\n会話と記憶も消えます。元に戻せません。`)) return;
                        try {
                          await api.deleteAgent(a.id);
                          await reloadConfig();
                        } catch (e) {
                          report(e);
                        }
                      }}
                    />
                  )}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                <Badge>{a.modelId}</Badge>
                <Badge tone={level === "off" ? "zinc" : "blue"}>思考 {thinkingLabel(model, level)}</Badge>
                {a.params?.temperature !== undefined && <Badge>temp {a.params.temperature}</Badge>}
              </div>
              {a.systemPrompt && <p className="mt-3 line-clamp-3 text-sm whitespace-pre-wrap text-zinc-500">{a.systemPrompt}</p>}
            </Card>
          );
        })}
      </div>
      {editing && <AgentForm kind={typeof editing === "string" ? editing : editing.kind} initial={typeof editing === "string" ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
