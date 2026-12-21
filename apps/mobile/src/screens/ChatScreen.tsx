// 話題ごとのチャット。sessionId がなければ、最初の送信で作る
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { Bot, Pencil, SquarePen } from "lucide-react-native";
import { resolveEffectiveModel, thinkingLabel, type ModelOverride, type UserInput } from "@karakuri/client";
import { pendingSends, useApp, useChat, useClient } from "@karakuri/client/react";
import { Conversation } from "../chat/Conversation";
import { ModelPicker } from "../chat/ModelPicker";
import { useCall } from "../voice/VoiceCall";
import { Button, Hint } from "../ui/kit";
import { useTheme } from "../ui/theme";

export function ChatScreen({ sessionId }: { sessionId?: string }) {
  const { api } = useClient();
  const t = useTheme();
  const { sessions, agents, models, settings, fresh, reloadSessions, report } = useApp();
  const session = sessions.find((s) => s.id === sessionId);
  const agent = agents.find((a) => a.id === (session?.agentId ?? settings.defaultAgentId));
  const chat = useChat(sessionId, () => void reloadSessions().catch(() => {}));
  const [draftOverride, setDraftOverride] = useState<ModelOverride>();
  const override = sessionId ? session?.override : draftOverride;
  const effective = resolveEffectiveModel(agent, models, override);
  const model = effective.model;

  // 削除されたチャット。写しの一覧には、新しいチャットがまだないことがある
  const lost = !!sessionId && fresh && !sessions.some((x) => x.id === sessionId);
  useEffect(() => {
    if (lost) router.replace("/new");
  }, [lost]);

  const send = async (input: UserInput) => {
    if (sessionId) return chat.send(input);
    try {
      const created = await api.createSession(draftOverride ? { override: draftOverride } : {});
      pendingSends.set(created.id, input);
      await reloadSessions().catch(() => {});
      router.replace(`/c/${created.id}` as never);
    } catch (e) {
      report(e);
    }
  };

  // 通話は会話につなぐので、まだなければ先に作る
  const call = useCall(sessionId ? { kind: "chat", sessionId } : undefined, {
    available: !!agent,
    override,
    sent: chat.messages.filter((m) => m.role === "user").slice(-1).flatMap((m) => m.parts.flatMap((pt) => (pt.type === "text" ? [pt.text.trim()] : []))),
    start: async () => {
      try {
        const created = await api.createSession(draftOverride ? { override: draftOverride } : {});
        await reloadSessions().catch(() => {});
        router.replace(`/c/${created.id}` as never);
        return { kind: "chat", sessionId: created.id };
      } catch (e) {
        report(e);
        return undefined;
      }
    },
  });

  const changeOverride = async (o: ModelOverride | undefined) => {
    if (!sessionId) return setDraftOverride(o);
    try {
      await api.updateSession(sessionId, { override: o ?? null });
      await reloadSessions();
    } catch (e) {
      report(e);
    }
  };

  return (
    <Conversation
      call={call}
      info={model && agent ? `${model.name ?? model.modelId} · 思考 ${thinkingLabel(model, effective.thinkingLevel)}${effective.isOverridden ? "（このチャットで変更中）" : ""}` : undefined}
      actions={[
        { label: "新しいチャット", icon: SquarePen, onPress: () => router.push("/new") },
        { label: "エージェントの設定", icon: Pencil, onPress: () => router.push("/settings/agents" as never) },
      ]}
      onAgent={() => router.push("/settings/agents" as never)}
      disabled={!agent}
      placeholder={agent ? `${agent.name} にメッセージを送信` : undefined}
      empty={
        agent ? undefined : (
          <View style={s.none}>
            <Bot size={40} color={t.surface2} />
            <Text style={{ fontWeight: "500", fontSize: 15, color: t.text, textAlign: "center" }}>チャット用のエージェントがまだありません</Text>
            <Hint style={{ textAlign: "center" }}>設定でプロバイダーとモデルを登録し、エージェントを作成してください。</Hint>
            <Button variant="primary" style={{ alignSelf: "center", marginTop: 12 }} onPress={() => router.push("/settings/providers" as never)}>
              設定を開く
            </Button>
          </View>
        )
      }
      sendWhileRunning={false}
      allowImages={!model || model.input.includes("image")}
      owns={(x) => !!sessionId && x.sessionId === sessionId}
      agent={agent}
      title={session?.title ?? "新しいチャット"}
      messages={chat.messages}
      draft={chat.draft}
      tools={chat.tools}
      running={chat.running}
      compacting={chat.compacting}
      compaction={chat.compaction}
      loading={chat.loading}
      error={chat.error}
      clearError={chat.clearError}
      rejected={chat.rejected}
      onSend={(input) => void send(input)}
      onAbort={sessionId ? () => void chat.abort().catch(report) : undefined}
      onDraft={sessionId ? (text) => void api.draftSession(sessionId, text).catch(() => undefined) : undefined}
      composerExtra={<ModelPicker agent={agent} override={override} scope="session" onChange={(o) => void changeOverride(o)} />}
    />
  );
}

const s = StyleSheet.create({ none: { maxWidth: 320, alignItems: "center", gap: 4 } });
