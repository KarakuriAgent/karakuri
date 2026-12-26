import { invalid, toEmoji, type ToolDriver } from "@karakuri/core";

const NAME = "react";

export interface ReactionInput {
  emoji: string;
  remove: boolean;
  /** 対象の発言に含まれる文字。なければ最後の発言 */
  quote?: string;
  /** 返信を書かずに番を終える */
  finish: boolean;
}

/** ユーザーの発言に、絵文字のリアクションを付け外しする */
export function reactionTools(o: {
  /** できなければ、理由を KarakuriError("invalid") で投げる */
  react(botId: string, input: ReactionInput): Promise<void>;
}): ToolDriver {
  return {
    kind: "reaction",
    needsAgent: true,
    label: "リアクション",
    description: "Bot が、ユーザーの発言に絵文字のリアクションを付け外しする（Bot の会話だけ）",
    multiple: false,
    system: true,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => [
      {
        name: NAME,
        label: "リアクション",
        defaultAction: "allow",
        description:
          "ユーザーの発言に、絵文字のリアクションを付けるか外す。気持ちを軽く伝えたいときに使い、毎回は付けない。相づちやお礼など、言葉の返信が要らない発言には、finish を true にするとリアクションだけで番を終えられる。質問や頼みごとには、finish を使わず返信も書く。",
        inputSchema: {
          type: "object",
          properties: {
            emoji: { type: "string", description: "絵文字 1 つ" },
            remove: { type: "boolean", description: "true なら、付けたものを外す" },
            quote: { type: "string", description: "前の発言に付けるとき、その発言に含まれる文字をそのまま書く。省略時はユーザーの最後の発言" },
            finish: { type: "boolean", description: "true なら、返信を書かずに番を終える" },
          },
          required: ["emoji"],
        },
      },
    ],
    execute: async (_p, tool, raw, ctx) => {
      if (tool !== NAME) throw invalid(`'${tool}' という道具はありません`);
      const a = (raw ?? {}) as Record<string, unknown>;
      const emoji = toEmoji(a.emoji);
      if (!emoji) throw invalid("emoji には、絵文字を 1 つだけ書いてください");
      const quote = typeof a.quote === "string" ? a.quote.trim() : "";
      const [remove, finish] = [a.remove === true, a.finish === true];
      await o.react(ctx.agentId, { emoji, remove, finish, ...(quote ? { quote } : {}) });
      return { content: [{ type: "text", text: `${emoji} を${remove ? "外しました" : "付けました"}` }], ...(finish ? { endTurn: true } : {}) };
    },
  };
}
