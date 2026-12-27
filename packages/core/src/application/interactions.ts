// 道具の途中で、サーバーがユーザーやモデルに頼むこと
import type { ModelReply, ModelRequest, QuestionAnswer, QuestionRecord, QuestionRequest } from "../domain/types.js";
import type { ToolContext, ToolSpec } from "../ports/index.js";
import { effectiveWindow, estimateTokens, IMAGE_TOKENS } from "./context-window.js";
import { oneShot, type OneShotDeps } from "./one-shot.js";
import type { QuestionService } from "./question-service.js";

/** 1 回の呼び出しで頼める回数 */
const MAX_PER_CALL = 10;
const MAX_OUTPUT_TOKENS = 4_096;
const MODEL_TIMEOUT_MS = 5 * 60_000;

export interface Interaction {
  /** 実際にユーザーに出した質問と、その結果。答えが決まると書き換わる */
  readonly asked: QuestionRecord[];
  ask(q: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer>;
  /** 断ったら undefined */
  generate(r: ModelRequest, signal: AbortSignal): Promise<ModelReply | undefined>;
}
export type Interact = (spec: Pick<ToolSpec, "origin">, ctx: Pick<ToolContext, "runId" | "sessionId" | "callId">) => Interaction | undefined;

export class Interactions {
  constructor(private readonly d: OneShotDeps & { questions: QuestionService }) {}

  /** background は、実行が終わった後に裏で待っている処理の分。runId には、その処理の ID を入れる */
  open(agentId: string, background = false): Interact {
    return (spec, ctx) => {
      const { origin } = spec;
      if (!origin) return undefined;
      let count = 0;
      const asked: QuestionRecord[] = [];
      let used = 0;
      const ask = async (request: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer> => {
        const p = await this.d.stores.toolProviders.get(origin.providerId);
        if (!p?.enabled) return { action: "cancel" };
        return this.d.questions.ask({ agentId, sessionId: ctx.sessionId, runId: ctx.runId, callId: ctx.callId, providerId: p.id, from: p.name, ...(background ? { background: true } : {}) }, request, signal, (r) => asked.push(r));
      };
      return {
        asked,
        ask: async (q, signal) => (++count > MAX_PER_CALL ? { action: "cancel" } : ask(q, signal)),
        generate: async (r, signal) => {
          if (++used > MAX_PER_CALL) return undefined;
          const mode = async () => (await this.d.stores.toolProviders.get(origin.providerId))?.sampling ?? "ask";
          const first = await mode();
          if (first === "deny") return undefined;
          if (first === "ask") {
            const a = await ask({ type: "model", ...(r.system ? { system: r.system } : {}), text: transcript(r), ...(imagesOf(r).length ? { images: imagesOf(r) } : {}) }, signal);
            if (a.action !== "accept" || (await mode()) === "deny") return undefined;
          }
          return this.generate(agentId, r, ctx, signal);
        },
      };
    };
  }

  /** Bot の会話・システムプロンプト・道具は渡さない */
  private async generate(agentId: string, r: ModelRequest, ctx: Pick<ToolContext, "sessionId">, signal: AbortSignal): Promise<ModelReply> {
    const { stores } = this.d;
    const agent = await stores.agents.get(agentId);
    const model = agent && (await stores.models.get(agent.modelId));
    const provider = model && (await stores.providers.get(model.providerId));
    if (!agent || !model || !provider) throw new Error("使えるモデルがありません");
    const images = imagesOf(r);
    if (images.length && !model.input.includes("image")) throw new Error("このモデルは画像を読めません");
    const maxTokens = Math.max(1, Math.min(model.maxTokens, MAX_OUTPUT_TOKENS, Math.floor(r.maxTokens) || MAX_OUTPUT_TOKENS));
    const text = transcript(r);
    const system = r.system ?? "";
    if (estimateTokens(system) + estimateTokens(text) + images.length * IMAGE_TOKENS + maxTokens > effectiveWindow(model, provider)) throw new Error("内容が長く、モデルに入りません");
    const reply = await oneShot(this.d, {
      agent, model, provider, system, text, images, maxTokens,
      runPrefix: "smp",
      sessionId: `sampling_${ctx.sessionId}`,
      signal: AbortSignal.any([signal, AbortSignal.timeout(MODEL_TIMEOUT_MS)]),
    });
    return { ...reply, model: model.modelId };
  }
}

const imagesOf = (r: ModelRequest) => r.messages.flatMap((m) => m.images ?? []);

/** モデルに渡す文章。ユーザーに見せるものと同じ */
const transcript = (r: ModelRequest) =>
  r.messages.length === 1 ? r.messages[0]!.text : r.messages.map((m) => `${m.role === "assistant" ? "アシスタント" : "ユーザー"}：${m.text}`).join("\n\n");
