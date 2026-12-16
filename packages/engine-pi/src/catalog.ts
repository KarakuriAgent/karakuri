import { findEnvKeys, getModels, getProviders, type KnownProvider } from "@mariozechner/pi-ai";
import type { CatalogProvider, ModelCatalog, ModelConfig, ProviderConfig, ThinkingControl } from "@karakuri/core";
import { fromPiModel, toPiModel } from "./mappers.js";
import { listProviderModels } from "./model-list.js";
import { completeModel } from "./stream.js";

/**
 * API キーの環境変数名。OAuth トークン（ANTHROPIC_OAUTH_TOKEN 等）は選ばず *_API_KEY を優先する。
 * pi-ai の findEnvKeys は「設定済みのもの」しか返さないので、無ければ慣例名にする。
 */
function envKeyFor(p: string): string {
  const set = findEnvKeys(p) ?? [];
  return set.find((k) => k.endsWith("_API_KEY")) ?? `${p.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
}

/** プロバイダーの API によるモデル探索と、それを補う pi-ai の組み込みカタログ */
export class PiModelCatalog implements ModelCatalog {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  listProviders(): CatalogProvider[] {
    return getProviders().flatMap((p) => {
      const models = getModels(p);
      const first = models[0];
      if (!first) return [];
      return [{ catalog: p, kind: first.api, baseUrl: first.baseUrl, envKey: envKeyFor(p), modelCount: models.length }];
    });
  }

  listModels(catalog: string) {
    return getModels(catalog as KnownProvider).map((m) => fromPiModel(m));
  }

  async discover(provider: ProviderConfig, apiKey: string | undefined) {
    const known = getProviders().find((p) => p === provider.catalog);
    const headers = known && getModels(known)[0]?.headers;
    return listProviderModels(provider, { fetchFn: this.fetchFn, apiKey, env: process.env, ...(headers ? { headers } : {}) });
  }

  async detectThinking(provider: ProviderConfig, model: ModelConfig, apiKey: string | undefined) {
    const tried: { control: ThinkingControl; off?: boolean; on?: boolean; error?: string }[] = [];
    for (const control of ["effort", "toggle", "template"] as const) {
      const pi = toPiModel({ ...model, thinking: { control } }, provider);
      /** 実際の送信経路を通し、思考が返ってきたかを見る */
      const thinks = async (reasoning?: "high") => {
        const msg = await completeModel(
          pi,
          { messages: [{ role: "user", content: "17×23は？ 答えだけを書いてください。", timestamp: Date.now() }] },
          { apiKey, maxTokens: Math.min(model.maxTokens, 2048), signal: AbortSignal.timeout(120_000), ...(reasoning ? { reasoning } : {}) },
        );
        if (msg.stopReason === "error" || msg.stopReason === "aborted") throw new Error(msg.errorMessage ?? msg.stopReason);
        return msg.content.some((c) => c.type === "thinking" && c.thinking.trim() !== "");
      };
      try {
        const off = await thinks();
        const on = await thinks("high");
        tried.push({ control, off, on });
        if (!off && on) return { thinking: { control }, tried };
      } catch (e) {
        tried.push({ control, error: (e as Error).message });
      }
    }
    return { thinking: null, tried };
  }

  async ping(provider: ProviderConfig, model: ModelConfig, apiKey: string | undefined) {
    const started = Date.now();
    try {
      const msg = await completeModel(
        toPiModel(model, provider),
        { systemPrompt: "Reply with a single word.", messages: [{ role: "user", content: "ping", timestamp: Date.now() }] },
        { apiKey, maxTokens: 64, signal: AbortSignal.timeout(30_000) },
      );
      const text = msg.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
      if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        return { ok: false, latencyMs: Date.now() - started, error: msg.errorMessage ?? msg.stopReason };
      }
      return { ok: true, latencyMs: Date.now() - started, text };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, error: (e as Error).message };
    }
  }
}
