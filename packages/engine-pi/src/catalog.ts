import { completeSimple, findEnvKeys, getModels, getProviders, type KnownProvider } from "@mariozechner/pi-ai";
import type { CatalogProvider, DiscoveredModel, ModelCatalog, ModelConfig, ProviderConfig, ThinkingControl, ThinkingLevel } from "@karakuri/core";
import { fromPiModel, toPiModel } from "./mappers.js";

/**
 * API キーの環境変数名。OAuth トークン（ANTHROPIC_OAUTH_TOKEN 等）は選ばず *_API_KEY を優先する。
 * pi-ai の findEnvKeys は「設定済みのもの」しか返さないので、無ければ慣例名にする。
 */
function envKeyFor(p: string): string {
  const set = findEnvKeys(p) ?? [];
  return set.find((k) => k.endsWith("_API_KEY")) ?? `${p.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
}

/** /models の 1 件。長さの項目名はサーバーによって違う */
interface ListedModel {
  id: string;
  display_name?: string;
  owned_by?: string;
  max_model_len?: number;
  context_length?: number;
}

/** omlx の /models/status の 1 件 */
interface OmlxStatus {
  id: string;
  model_type?: string;
  max_context_window?: number | null;
  max_tokens?: number | null;
  /** 例：["off", "low", "high", "xhigh"]。空なら思考なし */
  reasoning_levels?: string[] | null;
}

const LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];
const positive = (n: unknown): number | undefined => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined);

function fromOmlxStatus(s: OmlxStatus): Omit<DiscoveredModel, "modelId"> {
  const contextWindow = positive(s.max_context_window);
  const maxTokens = positive(s.max_tokens);
  const levels = s.reasoning_levels;
  return {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(s.model_type === "vlm" ? { input: ["text", "image"] as const satisfies ModelConfig["input"] } : s.model_type === "llm" ? { input: ["text"] as const satisfies ModelConfig["input"] } : {}),
    ...(!Array.isArray(levels)
      ? {}
      : levels.some((l) => l !== "off")
        ? { reasoning: true, thinking: { control: "effort" as const, levels: Object.fromEntries(LEVELS.map((l) => [l, levels.includes(l) ? (l === "off" ? "none" : l) : null])) } }
        : { reasoning: false, thinking: null }),
  };
}

/** pi-ai の組み込みカタログと、OpenAI 互換 / Anthropic の /models によるモデル探索 */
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
    const base = provider.baseUrl.replace(/\/$/, "");
    const isAnthropic = provider.kind === "anthropic-messages";
    const url = isAnthropic ? `${base}/v1/models?limit=1000` : `${base}/models`;
    const headers: Record<string, string> = { ...(provider.headers ?? {}) };
    if (apiKey) {
      if (isAnthropic) {
        headers["x-api-key"] = apiKey;
      } else headers.authorization = `Bearer ${apiKey}`;
    }
    if (isAnthropic) headers["anthropic-version"] = "2023-06-01";

    const res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    const body = (await res.json()) as { data?: ListedModel[]; models?: { name: string; model?: string }[] };
    const listed: ListedModel[] = body.data ?? body.models?.map((m) => ({ id: m.model ?? m.name, display_name: m.name })) ?? [];
    const status = listed.some((m) => m.owned_by === "omlx") ? await this.omlxStatus(base, headers) : new Map<string, OmlxStatus>();
    return listed.map((m): DiscoveredModel => {
      const contextWindow = positive(m.max_model_len) ?? positive(m.context_length);
      const detail = status.get(m.id);
      return {
        modelId: m.id,
        ...(m.display_name ? { name: m.display_name } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(detail ? fromOmlxStatus(detail) : {}),
      };
    });
  }

  /** omlx だけが返す詳しい情報（思考の深さ、画像対応など）。取れなくても一覧は使えるようにする */
  private async omlxStatus(base: string, headers: Record<string, string>): Promise<Map<string, OmlxStatus>> {
    try {
      const res = await this.fetchFn(`${base}/models/status`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return new Map();
      const body = (await res.json()) as { models?: OmlxStatus[] };
      return new Map((body.models ?? []).map((m) => [m.id, m]));
    } catch {
      return new Map();
    }
  }

  async detectThinking(provider: ProviderConfig, model: ModelConfig, apiKey: string | undefined) {
    const tried: { control: ThinkingControl; off?: boolean; on?: boolean; error?: string }[] = [];
    for (const control of ["effort", "toggle", "template"] as const) {
      const pi = toPiModel({ ...model, thinking: { control } }, provider);
      /** 実際の送信経路を通し、思考が返ってきたかを見る */
      const thinks = async (reasoning?: "high") => {
        const msg = await completeSimple(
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
      const msg = await completeSimple(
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
