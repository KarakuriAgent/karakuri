// プロバイダーの API からモデル一覧を取り、DiscoveredModel にそろえる
import type { DiscoveredModel, ModelConfig, ProviderConfig, ThinkingLevel } from "@karakuri/core";

type Json = Record<string, any>;
type Env = Record<string, string | undefined>;

export interface ModelListContext {
  fetchFn: typeof fetch;
  apiKey: string | undefined;
  /** 組み込みカタログが持つ固定のヘッダー（github-copilot など） */
  headers?: Record<string, string>;
  env: Env;
}

class HttpError extends Error {
  constructor(
    url: string,
    readonly status: number,
    hasKey: boolean,
  ) {
    super(`${url} → HTTP ${status}${!hasKey && (status === 401 || status === 403) ? "（API キーが設定されていません）" : ""}`);
  }
}

const MAX_PAGES = 20;
const positive = (...ns: unknown[]): number | undefined => ns.find((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0);
/** 会話に使えないモデルの種類と名前。種類を返さないプロバイダー（OpenAI など）があるので、カタログのものは名前でも見る */
const NON_CHAT_TYPE = /^(image|video|embeddings?|rerank(ing)?|transcription|transcribe|speech|tts|audio|realtime|evaluation|extraction|decision|moderation)$/;
const NON_CHAT_ID = /(embed|rerank|whisper|transcribe|moderation|dall-e|sora|imagen|veo-|realtime|[-_/](tts|image|audio|speech|live)([-_.]|$)|^(tts|babbage|davinci)-)/i;

export async function listProviderModels(provider: ProviderConfig, ctx: ModelListContext): Promise<DiscoveredModel[]> {
  const base = resolveBase(provider, ctx.env);
  const headers: Record<string, string> = { ...ctx.headers, ...provider.headers };
  const { apiKey } = ctx;
  const bearer = () => {
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  };
  const get = async (url: string): Promise<Json> => {
    const res = await ctx.fetchFn(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new HttpError(url, res.status, !!apiKey);
    return (await res.json()) as Json;
  };

  let found: DiscoveredModel[];
  if (provider.catalog === "cloudflare-workers-ai") {
    bearer();
    found = await listWorkersAi(base, get);
  } else {
    switch (provider.kind) {
      case "anthropic-messages":
        if (provider.catalog === "github-copilot") {
          bearer();
          found = readList(await get(`${base}/models`));
        } else found = await listAnthropic(base, headers, apiKey, provider.catalog, get);
        break;
      case "google-generative-ai":
        if (apiKey) headers["x-goog-api-key"] = apiKey;
        found = await listGoogle(base, get);
        break;
      case "bedrock-converse-stream":
        found = await listBedrock(base, headers, apiKey ?? ctx.env.AWS_BEARER_TOKEN_BEDROCK, get);
        break;
      case "azure-openai-responses":
        if (apiKey) headers["api-key"] = apiKey;
        found = readList(await get(`${base}/models`));
        break;
      case "google-vertex":
      case "openai-codex-responses":
        throw new Error(`${provider.kind} には、API キーで使えるモデル一覧の API がありません`);
      case "mistral-conversations":
        bearer();
        found = readList(await get(`${base}/v1/models`));
        break;
      default: {
        bearer();
        const body = await get(`${base}/models`);
        found = readList(body);
        if (itemsOf(body).some((m) => m.owned_by === "omlx")) found = await addOmlxStatus(base, found, get);
      }
    }
  }
  // 一覧に同じ ID が 2 度出るプロバイダーがある
  const unique = [...new Map(found.map((m) => [m.modelId, m])).values()];
  return provider.catalog ? unique.filter((m) => !NON_CHAT_ID.test(m.modelId)) : unique;
}

/** 接続先の {NAME} は、実行時と同じく環境変数で埋める */
function resolveBase(provider: ProviderConfig, env: Env): string {
  let base = provider.baseUrl;
  if (!base && provider.kind === "azure-openai-responses") {
    base = env.AZURE_OPENAI_BASE_URL?.trim() || (env.AZURE_OPENAI_RESOURCE_NAME ? `https://${env.AZURE_OPENAI_RESOURCE_NAME}.openai.azure.com/openai/v1` : "");
    if (!base) throw new Error("環境変数 AZURE_OPENAI_BASE_URL か AZURE_OPENAI_RESOURCE_NAME を設定してください");
  }
  return base
    .replace(/\{([A-Z_][A-Z0-9_]*)\}/g, (_m, name: string) => {
      const v = env[name];
      if (!v) throw new Error(`環境変数 ${name} を設定してください`);
      return v;
    })
    .replace(/\/+$/, "");
}

// ── 形式ごとの取得 ──────────────────────────────────────────

async function listAnthropic(base: string, headers: Record<string, string>, apiKey: string | undefined, catalog: string | undefined, get: (url: string) => Promise<Json>) {
  headers["anthropic-version"] ??= "2023-06-01";
  if (apiKey) {
    const official = new URL(base).hostname === "api.anthropic.com";
    if (catalog === "cloudflare-ai-gateway") headers["cf-aig-authorization"] = `Bearer ${apiKey}`;
    else if (official && apiKey.includes("sk-ant-oat")) {
      headers.authorization = `Bearer ${apiKey}`;
      headers["anthropic-beta"] = "oauth-2025-04-20";
    } else {
      headers["x-api-key"] = apiKey;
      // 互換 API には、一覧だけ Bearer で受けるものがある
      if (!official) headers.authorization = `Bearer ${apiKey}`;
    }
  }
  const items: Json[] = [];
  try {
    let after = "";
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await get(`${base}/v1/models?limit=1000${after}`);
      items.push(...itemsOf(page));
      if (!page.has_more || !page.last_id) break;
      after = `&after_id=${encodeURIComponent(page.last_id)}`;
    }
  } catch (e) {
    // Anthropic 互換の口には一覧がなく、隣の OpenAI 互換の口にだけある（xiaomi など）
    if (!(e instanceof HttpError && e.status === 404 && base.endsWith("/anthropic"))) throw e;
    return readList(await get(`${base.slice(0, -"/anthropic".length)}/v1/models`));
  }
  return readItems(items);
}

async function listGoogle(base: string, get: (url: string) => Promise<Json>): Promise<DiscoveredModel[]> {
  const items: Json[] = [];
  let token = "";
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await get(`${base}/models?pageSize=1000${token}`);
    items.push(...itemsOf(page));
    if (!page.nextPageToken) break;
    token = `&pageToken=${encodeURIComponent(page.nextPageToken)}`;
  }
  return readItems(items.filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent")));
}

async function listBedrock(base: string, headers: Record<string, string>, token: string | undefined, get: (url: string) => Promise<Json>): Promise<DiscoveredModel[]> {
  // IAM の鍵での署名には対応しない
  if (!token) throw new Error("Bedrock の一覧の取得には Bedrock の API キー（AWS_BEARER_TOKEN_BEDROCK）が必要です");
  headers.authorization = `Bearer ${token}`;
  const control = base.replace("://bedrock-runtime.", "://bedrock.");
  const models: Json[] = (await get(`${control}/foundation-models?byOutputModality=TEXT`)).modelSummaries ?? [];
  const read = (m: Json, id: string, name?: string): DiscoveredModel => ({
    modelId: id,
    ...(name ? { name } : {}),
    ...(Array.isArray(m.inputModalities) ? { input: inputOf(m.inputModalities) } : {}),
  });
  const byId = new Map(models.map((m) => [m.modelId as string, m]));
  const direct = models.filter((m) => m.inferenceTypesSupported?.includes("ON_DEMAND")).map((m) => read(m, m.modelId, m.modelName));
  // 新しいモデルは、推論プロファイル（us. や global. で始まる ID）でしか呼べない
  const profiles: DiscoveredModel[] = [];
  let next = "";
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await get(`${control}/inference-profiles?maxResults=1000${next}`);
    for (const p of (page.inferenceProfileSummaries ?? []) as Json[]) {
      const model = byId.get(String(p.models?.[0]?.modelArn ?? "").split("/").pop() ?? "");
      if (model) profiles.push(read(model, p.inferenceProfileId, p.inferenceProfileName));
    }
    if (!page.nextToken) break;
    next = `&nextToken=${encodeURIComponent(page.nextToken)}`;
  }
  return [...direct, ...profiles];
}

async function listWorkersAi(base: string, get: (url: string) => Promise<Json>): Promise<DiscoveredModel[]> {
  const url = `${base.replace(/\/v1$/, "")}/models/search?per_page=100&task=${encodeURIComponent("Text Generation")}`;
  const items: Json[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result: Json[] = (await get(`${url}&page=${page}`)).result ?? [];
    items.push(...result);
    if (result.length < 100) break;
  }
  return items.map((m) => {
    const contextWindow = positive(Number((m.properties as Json[] | undefined)?.find((p) => p.property_id === "context_window")?.value));
    return { modelId: m.name, ...(contextWindow ? { contextWindow } : {}) };
  });
}

// ── 1 件の読み取り ──────────────────────────────────────────

const itemsOf = (body: Json | Json[]): Json[] => (Array.isArray(body) ? body : (body.data ?? body.models ?? []));
const readList = (body: Json) => readItems(itemsOf(body));
const inputOf = (modalities: string[]): ModelConfig["input"] => (modalities.some((x) => /^image/i.test(x)) ? ["text", "image"] : ["text"]);

function readItems(items: Json[]): DiscoveredModel[] {
  return items.flatMap((m) => {
    // Google と ollama は id ではなく name で返す
    const id = String(m.id ?? m.model ?? m.name ?? "").replace(/^models\//, "");
    if (!id) return [];
    const type = m.type ?? m.capabilities?.type;
    if (typeof type === "string" && NON_CHAT_TYPE.test(type)) return [];
    const output: unknown = m.architecture?.output_modalities ?? m.modalities?.output;
    if (Array.isArray(output) && !output.includes("text")) return [];
    if (m.capabilities?.completion_chat === false) return [];
    return [readItem(id, m)];
  });
}

/** 項目の名前はプロバイダーによって違う。返ってこなかったものは入れない */
function readItem(modelId: string, m: Json): DiscoveredModel {
  const caps: Json = m.capabilities ?? {};
  const name = m.display_name ?? m.displayName ?? (m.id ? m.name : undefined);
  const contextWindow = positive(
    m.max_input_tokens,
    m.max_model_len,
    m.context_length,
    m.context_window,
    m.max_context_length,
    m.inputTokenLimit,
    m.limit?.context,
    caps.limits?.max_context_window_tokens,
    ...((m.providers as Json[] | undefined) ?? []).map((p) => p.context_length),
  );
  const maxTokens = positive(
    m.top_provider?.max_completion_tokens,
    m.max_completion_tokens,
    m.max_tokens,
    m.outputTokenLimit,
    m.limit?.output,
    caps.limits?.max_output_tokens,
    ...((m.providers as Json[] | undefined) ?? []).map((p) => p.max_completion_tokens),
  );
  const modalities: unknown = m.architecture?.input_modalities ?? m.modalities?.input;
  const vision = caps.image_input?.supported ?? caps.vision ?? caps.supports?.vision;
  const input = Array.isArray(modalities) ? inputOf(modalities) : typeof vision === "boolean" ? inputOf(vision ? ["image"] : []) : undefined;
  const reasoning = reasoningOf(m, caps);
  const cost = costOf(m);
  const thinking: Json | undefined = caps.thinking?.types;
  const compat = {
    // 思考の長さを数で指定できない Claude。stream.ts が送り方を変える
    ...(thinking?.adaptive && thinking.enabled ? { adaptiveThinkingOnly: thinking.adaptive.supported === true && thinking.enabled.supported === false } : {}),
    // 会話の ID をヘッダーで受け取りたいサーバー（プラグインが開くものなど）
    ...(caps.session_affinity_headers === true ? { sendSessionAffinityHeaders: true } : {}),
  };
  return {
    modelId,
    ...(name ? { name: String(name) } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(input ? { input } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(cost ? { cost } : {}),
    ...(Object.keys(compat).length ? { compat } : {}),
  };
}

function reasoningOf(m: Json, caps: Json): boolean | undefined {
  const direct = caps.thinking?.supported ?? caps.reasoning?.supported ?? caps.reasoning ?? m.thinking;
  if (typeof direct === "boolean") return direct;
  if (m.reasoning && typeof m.reasoning === "object") return true;
  const listed = m.supported_parameters ?? m.tags;
  return Array.isArray(listed) ? listed.includes("reasoning") : undefined;
}

function costOf(m: Json): ModelConfig["cost"] | undefined {
  const build = (scale: number, input: unknown, output: unknown, read: unknown, write: unknown) => {
    const n = (v: unknown) => (v === undefined || v === null ? NaN : Number((Number(v) * scale).toPrecision(10)));
    const cost = { input: n(input), output: n(output), cacheRead: n(read) || 0, cacheWrite: n(write) || 0 };
    return cost.input >= 0 && cost.output >= 0 ? cost : undefined;
  };
  // OpenRouter と Vercel は 1 トークンあたり（文字列）、opencode は 1M トークンあたり
  const p: Json | undefined = m.pricing;
  if (p && typeof (p.prompt ?? p.input) === "string") return build(1e6, p.prompt ?? p.input, p.completion ?? p.output, p.input_cache_read, p.input_cache_write);
  const t: Json | undefined = m.cost?.text;
  return t ? build(1, t.input?.price, t.output?.price, t.input?.cache?.read, t.input?.cache?.write) : undefined;
}

// ── omlx ────────────────────────────────────────────────────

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

/** omlx だけが返す詳しい情報（思考の深さ、画像対応など）。取れなくても一覧は使えるようにする */
async function addOmlxStatus(base: string, found: DiscoveredModel[], get: (url: string) => Promise<Json>): Promise<DiscoveredModel[]> {
  const body = await get(`${base}/models/status`).catch(() => ({}) as Json);
  const status = new Map(((body.models ?? []) as OmlxStatus[]).map((m) => [m.id, m]));
  return found.map((m) => {
    const s = status.get(m.modelId);
    return s ? { ...m, ...fromOmlxStatus(s) } : m;
  });
}
