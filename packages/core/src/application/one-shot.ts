// 会話とは別に、モデルを 1 回だけ使う
import { invalid } from "../domain/errors.js";
import { closestThinkingLevel, type ModelConfig, type ProviderConfig } from "../domain/types.js";
import type { AgentEngine, IdGenerator, Stores } from "../ports/index.js";
import { effectiveWindow, estimateTokens } from "./context-window.js";
import { makeApiKeyResolver } from "./spec-builder.js";

export interface OneShotDeps {
  stores: Stores;
  engine: AgentEngine;
  ids: IdGenerator;
  env?: Record<string, string | undefined>;
}

export async function oneShot(
  d: OneShotDeps,
  o: { agent: { id: string }; model: ModelConfig; provider: ProviderConfig; runPrefix: string; sessionId: string; system: string; text: string; images?: { mimeType: string; data: string }[]; maxTokens: number; signal: AbortSignal },
): Promise<{ text: string; truncated: boolean }> {
  o.signal.throwIfAborted();
  const handle = d.engine.start({
    runId: d.ids.next(o.runPrefix),
    sessionId: o.sessionId, // Bot の会話のキャッシュと混ぜない
    spec: {
      agentId: o.agent.id,
      model: o.model,
      provider: o.provider,
      getApiKey: makeApiKeyResolver(o.provider, d.stores.secrets, d.env ?? process.env),
      systemPrompt: o.system,
      thinkingLevel: closestThinkingLevel(o.model, "off"),
      params: { maxTokens: o.maxTokens },
      tools: [],
      resultMeta: new Map(),
      hooks: {},
    },
    history: [],
    input: { text: o.text, ...(o.images?.length ? { images: o.images } : {}) },
  });
  const onAbort = () => handle.abort();
  o.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const r = await handle.done;
    if (r.error || r.aborted) throw new Error(r.error ?? "aborted");
    const last = r.messages.findLast((m) => m.role === "assistant");
    return { text: last?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("") ?? "", truncated: last?.meta.stopReason === "length" };
  } finally {
    o.signal.removeEventListener("abort", onAbort);
  }
}

/** モデルを ID で選んで 1 回だけ使う。会話の外の作業（記憶の整理など）に使う */
export interface ModelCall {
  modelId: string;
  /** 実行 ID の頭。何の作業か */
  purpose: string;
  /** キャッシュを分けるための名前 */
  sessionId: string;
  system: string;
  text: string;
  maxTokens: number;
  signal: AbortSignal;
}

/** modelCaller が投げる invalid の details.reason。too_long は同じ内容では何度やっても入らない */
export type ModelCallFailure = "no_model" | "too_long";

export type CallModel = (c: ModelCall) => Promise<{ text: string; truncated: boolean }>;

export function modelCaller(d: OneShotDeps): CallModel {
  return async (c) => {
    const model = await d.stores.models.get(c.modelId);
    const provider = model && (await d.stores.providers.get(model.providerId));
    if (!model || !provider) throw invalid(`モデル '${c.modelId}' が見つかりません`, { reason: "no_model" });
    const maxTokens = Math.max(1, Math.min(model.maxTokens, c.maxTokens));
    if (estimateTokens(c.system) + estimateTokens(c.text) + maxTokens > effectiveWindow(model, provider)) throw invalid("内容が長く、モデルに入りません", { reason: "too_long" });
    return oneShot(d, { agent: { id: c.purpose }, model, provider, runPrefix: c.purpose, sessionId: c.sessionId, system: c.system, text: c.text, maxTokens, signal: c.signal });
  };
}
