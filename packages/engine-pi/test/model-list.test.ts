import { describe, expect, it } from "vitest";
import { getModels, getProviders } from "@mariozechner/pi-ai";
import { listProviderModels } from "../src/model-list.js";

/** URL の前方一致で応答を返し、届いた要求を記録する */
function fake(routes: Record<string, unknown>) {
  const seen: { url: string; headers: Headers }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), headers: new Headers(init?.headers) });
    const hit = Object.keys(routes).filter((k) => String(url).startsWith(k)).sort((a, b) => b.length - a.length)[0];
    return hit ? Response.json(routes[hit]) : new Response("", { status: 404 });
  }) as typeof fetch;
  return { seen, fetchFn };
}
const provider = (catalog: string | undefined, kind: string, baseUrl: string) => ({ id: "p", kind, baseUrl, ...(catalog ? { catalog } : {}) });

describe("listProviderModels", () => {
  it("follows pages and reads capabilities of Anthropic", async () => {
    const caps = (enabled: boolean) => ({ image_input: { supported: true }, thinking: { supported: true, types: { enabled: { supported: enabled }, adaptive: { supported: true } } } });
    const { seen, fetchFn } = fake({
      "https://api.anthropic.com/v1/models?limit=1000": { data: [{ type: "model", id: "a", display_name: "A", max_input_tokens: 1000000, max_tokens: 128000, capabilities: caps(false) }], has_more: true, last_id: "a" },
      "https://api.anthropic.com/v1/models?limit=1000&after_id=a": { data: [{ type: "model", id: "b", capabilities: caps(true) }], has_more: false },
    });
    const r = await listProviderModels(provider("anthropic", "anthropic-messages", "https://api.anthropic.com"), { fetchFn, apiKey: "k", env: {} });
    expect(r).toEqual([
      { modelId: "a", name: "A", contextWindow: 1000000, maxTokens: 128000, input: ["text", "image"], reasoning: true, compat: { adaptiveThinkingOnly: true } },
      { modelId: "b", input: ["text", "image"], reasoning: true, compat: { adaptiveThinkingOnly: false } },
    ]);
    expect(seen[0]!.headers.get("x-api-key")).toBe("k");
    expect(seen[0]!.headers.get("authorization")).toBeNull();
  });

  it("falls back to the neighbouring OpenAI endpoint when the Anthropic one has no list", async () => {
    const { seen, fetchFn } = fake({ "https://x.example/v1/models": { data: [{ id: "mimo" }] } });
    const r = await listProviderModels(provider("xiaomi", "anthropic-messages", "https://x.example/anthropic"), { fetchFn, apiKey: "k", env: {} });
    expect(r).toEqual([{ modelId: "mimo" }]);
    expect(seen[1]!.headers.get("authorization")).toBe("Bearer k");
  });

  it("reads Google", async () => {
    const { seen, fetchFn } = fake({
      "https://g.example/v1beta/models": {
        models: [
          { name: "models/gemini-x", displayName: "Gemini X", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent"], thinking: true },
          { name: "models/text-x", supportedGenerationMethods: ["embedContent"] },
        ],
      },
    });
    const r = await listProviderModels(provider("google", "google-generative-ai", "https://g.example/v1beta"), { fetchFn, apiKey: "k", env: {} });
    expect(r).toEqual([{ modelId: "gemini-x", name: "Gemini X", contextWindow: 1048576, maxTokens: 65536, reasoning: true }]);
    expect(seen[0]!.headers.get("x-goog-api-key")).toBe("k");
    expect(seen[0]!.url).not.toContain("key=");
  });

  it("reads prices per token and skips models that cannot chat", async () => {
    const { fetchFn } = fake({
      "https://o.example/v1/models": {
        data: [
          { id: "x/chat", name: "Chat", context_length: 1000, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, top_provider: { max_completion_tokens: 100 }, pricing: { prompt: "0.000004", completion: "0.00002", input_cache_read: "0.0000002" }, supported_parameters: ["reasoning"] },
          { id: "x/draw", architecture: { output_modalities: ["image"] } },
          { id: "x/vec", type: "embedding" },
          { id: "gpt-image-1" },
          { id: "gpt-9" },
        ],
      },
    });
    const r = await listProviderModels(provider("openrouter", "openai-completions", "https://o.example/v1"), { fetchFn, apiKey: "k", env: {} });
    expect(r).toEqual([
      { modelId: "x/chat", name: "Chat", contextWindow: 1000, maxTokens: 100, input: ["text"], reasoning: true, cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 } },
      { modelId: "gpt-9" },
    ]);
  });

  it("keeps every model of a server the user added, whatever its name", async () => {
    const { fetchFn } = fake({ "http://127.0.0.1/v1/models": { data: [{ id: "my-audio-llm" }] } });
    expect(await listProviderModels(provider(undefined, "openai-completions", "http://127.0.0.1/v1"), { fetchFn, apiKey: undefined, env: {} })).toEqual([{ modelId: "my-audio-llm" }]);
  });

  it("turns on the session header when a server asks for it", async () => {
    const { fetchFn } = fake({
      "http://127.0.0.1:1/v1/models": { data: [{ id: "a", name: "A", context_length: 200_000, capabilities: { session_affinity_headers: true } }, { id: "b" }] },
    });
    expect(await listProviderModels(provider(undefined, "openai-completions", "http://127.0.0.1:1/v1"), { fetchFn, apiKey: undefined, env: {} })).toEqual([
      { modelId: "a", name: "A", contextWindow: 200_000, compat: { sendSessionAffinityHeaders: true } },
      { modelId: "b" },
    ]);
  });

  it("lists on-demand models and inference profiles of Bedrock", async () => {
    const { seen, fetchFn } = fake({
      "https://bedrock.us-east-1.amazonaws.com/foundation-models": { modelSummaries: [{ modelId: "a.one", modelName: "One", inputModalities: ["TEXT"], inferenceTypesSupported: ["ON_DEMAND"] }, { modelId: "a.two", inputModalities: ["TEXT", "IMAGE"], inferenceTypesSupported: ["INFERENCE_PROFILE"] }] },
      "https://bedrock.us-east-1.amazonaws.com/inference-profiles": { inferenceProfileSummaries: [{ inferenceProfileId: "us.a.two", inferenceProfileName: "US Two", models: [{ modelArn: "arn:aws:bedrock:us-east-1::foundation-model/a.two" }] }] },
    });
    const p = provider("amazon-bedrock", "bedrock-converse-stream", "https://bedrock-runtime.us-east-1.amazonaws.com");
    expect(await listProviderModels(p, { fetchFn, apiKey: "k", env: {} })).toEqual([
      { modelId: "a.one", name: "One", input: ["text"] },
      { modelId: "us.a.two", name: "US Two", input: ["text", "image"] },
    ]);
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer k");
    await expect(listProviderModels(p, { fetchFn, apiKey: undefined, env: {} })).rejects.toThrow("AWS_BEARER_TOKEN_BEDROCK");
  });

  it("asks an API for every catalog provider except the two without one", async () => {
    const env = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_GATEWAY_ID: "gw", AZURE_OPENAI_RESOURCE_NAME: "res" };
    const without: string[] = [];
    for (const name of getProviders()) {
      const m = getModels(name)[0]!;
      const seen: string[] = [];
      const fetchFn = (async (url: string | URL | Request) => {
        seen.push(String(url));
        return Response.json({ data: [] });
      }) as typeof fetch;
      await listProviderModels(provider(name, m.api, m.baseUrl), { fetchFn, apiKey: "k", env }).catch(() => without.push(name));
      for (const u of seen) expect(() => new URL(u)).not.toThrow();
      expect(seen.join()).not.toContain("{");
    }
    expect(without.sort()).toEqual(["google-vertex", "openai-codex"]);
  });
});
