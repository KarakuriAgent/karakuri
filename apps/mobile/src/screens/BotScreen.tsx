// Bot の会話。送信はすぐ終わり、進み具合は全体のイベントで受け取る
import { useEffect, useState } from "react";
import { resolveEffectiveModel, type ModelOverride } from "@karakuri/client";
import { useApp, useBotChat, useClient, useVisible } from "@karakuri/client/react";
import { Conversation } from "../chat/Conversation";
import { ModelPicker } from "../chat/ModelPicker";

export function BotScreen({ botId }: { botId: string }) {
  const { api } = useClient();
  const { bots, models, settings, report } = useApp();
  const bot = bots.find((b) => b.id === botId);
  const chat = useBotChat(botId);
  const visible = useVisible();
  /** 画面を開いている間だけの上書き。予定などの自律動作には効かない */
  const [override, setOverride] = useState<ModelOverride>();
  const effective = resolveEffectiveModel(bot, models, override);

  const unread = !!bot?.state.unread && visible && !chat.loading;
  useEffect(() => {
    if (unread) api.readBot(botId).catch(() => {}); // 失敗しても、次に開いたときに既読になる
  }, [unread, botId, api]);

  return (
    <Conversation
      owns={(x) => x.agentId === botId}
      agent={bot}
      title={bot?.name ?? "Bot"}
      messages={chat.messages}
      draft={chat.draft}
      tools={chat.tools}
      running={chat.running}
      loading={chat.loading}
      error={chat.error}
      clearError={chat.clearError}
      rejected={chat.rejected}
      pending={chat.pending}
      older={chat.older}
      showOthers={botId === settings.mainBotId}
      notice={chat.organizing ? "記憶を整理しています…" : undefined}
      onSend={(input) => {
        const sendOverride = override && !effective.missingModelId ? override : undefined;
        void chat.send({ ...input, ...(sendOverride ? { override: sendOverride } : {}) });
      }}
      onAbort={() => void api.abortBot(botId).catch(report)}
      onDraft={(text) => void api.draftBot(botId, text).catch(() => undefined)}
      composerExtra={<ModelPicker agent={bot} override={override} onChange={setOverride} note="画面を開いている間だけ変わります。予定などで動くときは既定のままです" />}
    />
  );
}
