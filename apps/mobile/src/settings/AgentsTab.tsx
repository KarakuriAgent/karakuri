// Web の settings/AgentsTab.tsx を移したもの
import { useState } from "react";
import { Text, View } from "react-native";
import { Pencil, Plus, Trash2 } from "lucide-react-native";
import { closestLevel, thinkingLabel, type AgentProfile } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Avatar } from "../ui/Avatar";
import { Badge, Button, Card, confirmAsk, EmptyState, mono, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { AgentForm } from "./AgentForm";

export function AgentsTab() {
  const { api } = useClient();
  const { agents, groups, models, settings, reloadConfig, report } = useApp();
  const t = useTheme();
  const [editing, setEditing] = useState<AgentProfile | AgentProfile["kind"] | null>(null);

  return (
    <View style={{ gap: 16 }}>
      {/* チャット用は 1 体だけ。いなければ作れるようにする */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        {!settings.defaultAgentId && (
          <Button icon={Plus} onPress={() => setEditing("chat")} disabled={models.length === 0}>
            チャット用を作成
          </Button>
        )}
        <Button variant="primary" icon={Plus} onPress={() => setEditing("bot")} disabled={models.length === 0}>
          Bot を作成
        </Button>
      </View>
      {agents.length === 0 && <EmptyState title="エージェントがありません">{models.length === 0 ? "先にモデルを登録してください。" : "右上のボタンから作成してください。"}</EmptyState>}
      <View style={{ gap: 12 }}>
        {agents.map((a) => {
          const isChat = a.kind === "chat";
          const model = models.find((m) => m.id === a.modelId);
          const level = closestLevel(model, a.thinkingLevel);
          return (
            <Card key={a.id} padding={16} style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <Avatar agent={a} size={40} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Txt numberOfLines={1} style={{ fontSize: 16, lineHeight: 24, fontWeight: "500", flexShrink: 1 }}>
                      {a.name}
                    </Txt>
                    <Badge tone={isChat ? "green" : "zinc"}>{isChat ? "チャット用" : `Bot · ${groups.find((g) => g.id === a.groupId)?.name ?? ""}`}</Badge>
                    {(a.id === settings.mainBotId || groups.some((g) => g.leadBotId === a.id)) && <Badge tone="amber">メイン</Badge>}
                  </View>
                  <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>{a.id}</Text>
                </View>
                <View style={{ flexDirection: "row", flexShrink: 0 }}>
                  <Button size="sm" variant="ghost" icon={Pencil} onPress={() => setEditing(a)} accessibilityLabel="編集" />
                  {!isChat && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon={Trash2}
                      accessibilityLabel="削除"
                      onPress={async () => {
                        if (!(await confirmAsk(`「${a.name}」を削除しますか？\n会話と記憶も消えます。元に戻せません。`, { ok: "削除", destructive: true }))) return;
                        try {
                          await api.deleteAgent(a.id);
                          await reloadConfig();
                        } catch (e) {
                          report(e);
                        }
                      }}
                    />
                  )}
                </View>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                <Badge>{a.modelId}</Badge>
                <Badge tone={level === "off" ? "zinc" : "blue"}>思考 {thinkingLabel(model, level)}</Badge>
                {a.params?.temperature !== undefined && <Badge>temp {a.params.temperature}</Badge>}
              </View>
              {a.systemPrompt ? (
                <Text numberOfLines={3} style={{ fontSize: 14, lineHeight: 20, color: t.subtle }}>
                  {a.systemPrompt}
                </Text>
              ) : null}
            </Card>
          );
        })}
      </View>
      {editing && <AgentForm kind={typeof editing === "string" ? editing : editing.kind} initial={typeof editing === "string" ? undefined : editing} onClose={() => setEditing(null)} />}
    </View>
  );
}
