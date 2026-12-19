// 話題ごとのチャット。sessionId がなければ、最初の送信で作る
import { useState } from "react";
import { router } from "expo-router";
import type { ModelOverride, UserInput } from "@karakuri/client";
import { pendingSends, useApp, useChat, useClient } from "@karakuri/client/react";
import { Conversation } from "../chat/Conversation";
import { ModelPicker } from "../chat/ModelPicker";

export function ChatScreen({ sessionId }: { sessionId?: string }) {
  const { api } = useClient();
  const { sessions, agents, settings, reloadSessions, report } = useApp();
  const session = sessions.find((s) => s.id === sessionId);
  const agent = agents.find((a) => a.id === (session?.agentId ?? settings.defaultAgentId));
  const chat = useChat(sessionId, () => void reloadSessions().catch(() => {}));
  const [draftOverride, setDraftOverride] = useState<ModelOverride>();
  const override = sessionId ? session?.override : draftOverride;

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
      owns={(x) => !!sessionId && x.sessionId === sessionId}
      agent={agent}
      title={session?.title ?? "新しいチャット"}
      messages={chat.messages}
      draft={chat.draft}
      tools={chat.tools}
      running={chat.running}
      loading={chat.loading}
      error={chat.error}
      clearError={chat.clearError}
      rejected={chat.rejected}
      onSend={(input) => void send(input)}
      onAbort={sessionId ? () => void chat.abort().catch(report) : undefined}
      onDraft={sessionId ? (text) => void api.draftSession(sessionId, text).catch(() => undefined) : undefined}
      composerExtra={<ModelPicker agent={agent} override={override} onChange={(o) => void changeOverride(o)} note="このチャットに保存されます" />}
    />
  );
}
