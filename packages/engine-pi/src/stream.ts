// pi-ai 0.73.1 より新しい Claude に合わせて、送る内容を直す
import { adaptiveThinkingOnly, canDisableAdaptiveThinking, claudeVersion } from "@karakuri/core";
import { streamSimple, type AssistantMessage, type Context, type Model, type SimpleStreamOptions } from "@mariozechner/pi-ai";

type Payload = Record<string, any>;

/** 思考の長さを数で指定できないモデルか */
const adaptiveOnly = (model: Model<string>) => adaptiveThinkingOnly({ modelId: model.id, compat: model.compat as Payload | undefined });

const BINDING_BETA = "thinking-binding-controls-2026-08-01";

/** 過去の思考が、それより前の会話と結び付いているモデルか */
function bindsThinking(model: Model<string>, apiKey: string | undefined): boolean {
  const c = claudeVersion(model.id);
  return new URL(model.baseUrl).hostname === "api.anthropic.com" && !apiKey?.includes("sk-ant-oat") && (!c || c.version > 500);
}

export const streamModel = ((model: Model<string>, context: Context, options?: SimpleStreamOptions) => {
  if (model.api !== "anthropic-messages" || !adaptiveOnly(model)) return streamSimple(model, context, options);
  const level = options?.reasoning;
  const binds = bindsThinking(model, options?.apiKey);
  const beta = options?.headers?.["anthropic-beta"] ?? model.headers?.["anthropic-beta"];
  return streamSimple(model, context, {
    ...options,
    ...(binds ? { headers: { ...options?.headers, "anthropic-beta": beta ? `${beta},${BINDING_BETA}` : BINDING_BETA } } : {}),
    onPayload: async (payload, m) => {
      const { temperature: _t, top_p: _p, top_k: _k, ...p } = ((await options?.onPayload?.(payload, m)) ?? payload) as Payload;
      if (!level && canDisableAdaptiveThinking(model.id)) return p;
      return {
        ...p,
        thinking: {
          type: "adaptive",
          display: "summarized",
          // karakuri は古い会話を省くので、つながらなくなった思考はエラーにせず捨ててもらう
          ...(binds ? { block_binding: { prefix_mismatch_behavior: "drop_block" } } : {}),
        },
        output_config: { ...p.output_config, effort: !level || level === "minimal" ? "low" : level },
      };
    },
  });
}) as typeof streamSimple;

export const completeModel = (model: Model<string>, context: Context, options?: SimpleStreamOptions): Promise<AssistantMessage> => streamModel(model, context, options).result();
