import { defaultTimezone, formatTimestamp, invalid, systemClock, type Clock, type ToolDriver } from "@karakuri/core";

export { choiceTools } from "./choices.js";
export { reactionTools } from "./reaction.js";
export { scheduleTools } from "./schedule.js";
export { conversationTools } from "./conversations.js";

/** 設定のいらない、害のない道具 */
export function basicTools(opts: { clock?: Clock; timezone?: () => Promise<string | undefined> } = {}): ToolDriver {
  const clock = opts.clock ?? systemClock;
  return {
    kind: "basic",
    label: "基本の道具",
    description: "現在時刻など、設定のいらない道具",
    multiple: false,
    system: true,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => [
      {
        name: "current_time",
        label: "現在時刻",
        defaultAction: "allow",
        description:
          "今の日時を調べる。メッセージの受信日時（at）で足りるときは使わない。長い作業の途中で今の時刻が必要なときや、ほかの地域の時刻を知りたいときに使う。",
        inputSchema: {
          type: "object",
          properties: { timezone: { type: "string", description: "America/New_York のような IANA 名。省略時はユーザーのタイムゾーン" } },
        },
      },
    ],
    execute: async (_p, tool, args) => {
      if (tool !== "current_time") throw invalid(`'${tool}' という道具はありません`);
      const timezone = (args as { timezone?: string }).timezone?.trim() || (await opts.timezone?.()) || defaultTimezone();
      try {
        return { content: [{ type: "text", text: `${formatTimestamp(clock.now().toISOString(), timezone)} ${timezone}` }] };
      } catch (e) {
        if (e instanceof RangeError) throw invalid(`'${timezone}' というタイムゾーンはありません。Asia/Tokyo のような名前で指定してください`);
        throw e;
      }
    },
  };
}
