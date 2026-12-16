// 会話とは別に、モデルを 1 回だけ使う
import type { AgentProfile, ModelConfig, ProviderConfig } from "../domain/types.js";
import type { AgentEngine, IdGenerator, Stores } from "../ports/index.js";
import { makeApiKeyResolver } from "./spec-builder.js";

export interface OneShotDeps {
  stores: Stores;
  engine: AgentEngine;
  ids: IdGenerator;
  env?: Record<string, string | undefined>;
}

export async function oneShot(
  d: OneShotDeps,
  o: { agent: AgentProfile; model: ModelConfig; provider: ProviderConfig; runPrefix: string; sessionId: string; system: string; text: string; images?: { mimeType: string; data: string }[]; maxTokens: number; signal: AbortSignal },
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
      thinkingLevel: "off",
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
