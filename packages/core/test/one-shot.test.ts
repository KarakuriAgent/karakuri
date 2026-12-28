import { describe, expect, it, vi } from "vitest";
import { oneShot } from "../src/application/one-shot.js";
import { emptyUsage, type ModelConfig, type ProviderConfig } from "../src/domain/types.js";
import type { AgentEngine, ResolvedAgentSpec, Stores } from "../src/ports/index.js";

const provider: ProviderConfig = {
  id: "omlx",
  kind: "openai-completions",
  baseUrl: "http://127.0.0.1:8000/v1",
};

const baseModel = (overrides: Partial<ModelConfig>): ModelConfig => ({
  id: "omlx/test",
  providerId: "omlx",
  modelId: "test",
  name: "test",
  contextWindow: 32768,
  maxTokens: 4096,
  reasoning: true,
  input: ["text"],
  ...overrides,
});

async function runWith(model: ModelConfig): Promise<ResolvedAgentSpec> {
  let captured: ResolvedAgentSpec | undefined;
  const engine: AgentEngine = {
    id: "test",
    start: vi.fn((req) => {
      captured = req.spec;
      return {
        events: (async function* () {})(),
        done: Promise.resolve({
          messages: [
            {
              id: "m1",
              sessionId: req.sessionId,
              role: "assistant" as const,
              parts: [{ type: "text" as const, text: '{"decision":"allow","reason":"ok"}' }],
              createdAt: "2026-12-29T00:00:00.000Z",
              meta: { runId: req.runId, stopReason: "stop" as const },
            },
          ],
          usage: emptyUsage(),
          aborted: false,
        }),
        abort: vi.fn(),
      };
    }),
  };
  const stores = {
    secrets: { get: vi.fn(async () => undefined) },
  } as unknown as Stores;

  await oneShot(
    {
      stores,
      engine,
      ids: { next: (p) => `${p}_1` },
    },
    {
      agent: { id: "karakuri" },
      model,
      provider,
      runPrefix: "jdg",
      sessionId: "judge_s1",
      system: "judge",
      text: "{}",
      maxTokens: 2048,
      signal: new AbortController().signal,
    },
  );
  return captured!;
}

describe("oneShot", () => {
  it("uses off for models that allow disabling thinking", async () => {
    const spec = await runWith(
      baseModel({
        modelId: "Qwen4-35B-A3B-MLX-4bit",
        thinking: { control: "effort", levels: { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh" } },
      }),
    );
    expect(spec.thinkingLevel).toBe("off");
  });

  it("falls back to the shallowest allowed thinking level when off is disallowed", async () => {
    const muse = await runWith(
      baseModel({
        modelId: "Muse-Glimmer-1.5-30B-INT4-Q4_K-CHiPS",
        thinking: { control: "effort", levels: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh" } },
      }),
    );
    expect(muse.thinkingLevel).toBe("low");

    const claude = await runWith(
      baseModel({
        id: "anthropic/claude-opus-5-5",
        providerId: "anthropic",
        modelId: "claude-opus-5-5",
      }),
    );
    expect(claude.thinkingLevel).toBe("minimal");
  });
});
