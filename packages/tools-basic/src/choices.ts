import { invalid, MAX_CHOICE_CHARS, type ToolDriver } from "@karakuri/core";

const NAME = "ask_choice";
const MAX_OPTIONS = 8;
const MAX_QUESTION = 2_000;

/** ユーザーに選択肢のボタンを出す。答えはふつうの発言として届くので、待たずに番を終える */
export function choiceTools(o: {
  /** 出せない理由。出せるなら undefined */
  claim(botId: string): Promise<string | undefined>;
}): ToolDriver {
  return {
    kind: "choices",
    needsAgent: true,
    label: "選択肢つきの質問",
    description: "Bot が、選択肢のボタンを付けて質問する（Bot の会話だけ）",
    multiple: false,
    system: true,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => [
      {
        name: NAME,
        label: "選択肢つきの質問",
        defaultAction: "allow",
        description:
          "ユーザーに質問し、答えの候補をボタンで見せる。答えがいくつかに絞れて、選んでもらう方が早いときに使う。呼ぶと番が終わり、答えは次のユーザーの発言として届く（ボタンを使わず、自由に書いて答えることもある）。質問は question にだけ書き、返信の文章では繰り返さない。",
        inputSchema: {
          type: "object",
          properties: {
            question: { type: "string", description: "質問の文" },
            options: { type: "array", minItems: 2, maxItems: MAX_OPTIONS, items: { type: "string", maxLength: MAX_CHOICE_CHARS }, description: "選択肢。押すと、その文字がそのままユーザーの発言になるので、答えとして読める短い文にする" },
          },
          required: ["question", "options"],
        },
      },
    ],
    execute: async (_p, tool, raw, ctx) => {
      if (tool !== NAME) throw invalid(`'${tool}' という道具はありません`);
      const a = (raw ?? {}) as { question?: unknown; options?: unknown };
      const question = typeof a.question === "string" ? a.question.trim() : "";
      if (!question || question.length > MAX_QUESTION) throw invalid(`question に質問を ${MAX_QUESTION} 文字までで書いてください`);
      const options = [...new Set((Array.isArray(a.options) ? a.options : []).map((x) => (typeof x === "string" ? x.trim() : "")))];
      if (options.length < 2 || options.length > MAX_OPTIONS || options.some((x) => !x || x.length > MAX_CHOICE_CHARS)) throw invalid(`options には、違う選択肢を 2〜${MAX_OPTIONS} 個、それぞれ ${MAX_CHOICE_CHARS} 文字までで書いてください`);
      const refused = await o.claim(ctx.agentId);
      if (refused) throw invalid(refused);
      return { content: [{ type: "text", text: "質問と選択肢をユーザーに見せました。答えは、次のユーザーの発言で届きます" }], choices: { question, options } };
    },
  };
}
