// pi-ai 0.73.1 より新しい Claude に合わせて、送る内容を直す
import { streamSimple, type AssistantMessage, type Context, type Model, type SimpleStreamOptions } from "@mariozechner/pi-ai";

type Payload = Record<string, any>;

/** "claude-opus-5-5"、"anthropic/claude-opus-5.5"、"claude-sonnet-5-20260101" などから系列と版（5.5 なら 505）を読む */
function claudeVersion(id: string): { family: string; version: number } | undefined {
  const m = /claude-(fable|mythos|opus|sonnet|haiku)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/.exec(id);
  return m ? { family: m[1]!, version: Number(m[2]) * 100 + Number(m[3] ?? 0) } : undefined;
}

/** 思考の長さを数で指定できないモデルか。一覧の API の答えがあればそれに従い、なければ名前で決める */
function adaptiveOnly(model: Model<string>): boolean {
  const reported = (model.compat as Payload | undefined)?.adaptiveThinkingOnly;
  if (typeof reported === "boolean") return reported;
  const c = claudeVersion(model.id);
  return !!c && c.version >= 407;
}

/** 思考を止められるモデルか。止められないものは、いちばん浅くして代える */
function canDisable(id: string): boolean {
  const c = claudeVersion(id);
  if (!c) return false;
  return c.version < 500 || (c.version === 500 && (c.family === "opus" || c.family === "sonnet")) || c.family === "haiku";
}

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
      if (!level && canDisable(model.id)) return p;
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
