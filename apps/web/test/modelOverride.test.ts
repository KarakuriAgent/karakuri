import { describe, expect, it } from "vitest";
import type { AgentProfile, ModelConfig } from "../src/lib/api";
import { buildModelOverride, resolveEffectiveModel } from "../src/lib/modelOverride";

const models: ModelConfig[] = [
  { id: "p/base", providerId: "p", modelId: "base", name: "Base", contextWindow: 100_000, maxTokens: 16_000, reasoning: true, input: ["text", "image"] },
  {
    id: "p/toggle",
    providerId: "p",
    modelId: "toggle",
    name: "Toggle",
    contextWindow: 32_000,
    maxTokens: 4_000,
    reasoning: true,
    thinking: { control: "toggle" },
    input: ["text"],
  },
  { id: "p/plain", providerId: "p", modelId: "plain", name: "Plain", contextWindow: 200_000, maxTokens: 8_000, reasoning: false, input: ["text"] },
];

const agent: AgentProfile = {
  id: "chat",
  kind: "chat",
  name: "Chat",
  modelId: "p/base",
  thinkingLevel: "medium",
  systemPrompt: "",
  tools: [],
  skills: [],
};

describe("modelOverride helpers", () => {
  it("resolves default settings when override is undefined", () => {
    const r = resolveEffectiveModel(agent, models, undefined);
    expect(r.model?.id).toBe("p/base");
    expect(r.thinkingLevel).toBe("medium");
    expect(r.isOverridden).toBe(false);
    expect(r.missingModelId).toBeUndefined();
    expect(r.narrowerContext).toBe(false);
  });

  it("rounds thinkingLevel to model capabilities and detects narrower context", () => {
    const r = resolveEffectiveModel(agent, models, { modelId: "p/toggle" });
    expect(r.model?.id).toBe("p/toggle");
    expect(r.thinkingLevel).toBe("high");
    expect(r.isOverridden).toBe(true);
    expect(r.narrowerContext).toBe(true);

    const rPlain = resolveEffectiveModel(agent, models, { modelId: "p/plain", thinkingLevel: "high" });
    expect(rPlain.thinkingLevel).toBe("off");
    expect(rPlain.isOverridden).toBe(true);
    expect(rPlain.narrowerContext).toBe(false);
  });

  it("falls back to default model and thinkingLevel when override modelId was deleted", () => {
    const r = resolveEffectiveModel(agent, models, { modelId: "p/deleted", thinkingLevel: "xhigh" });
    expect(r.missingModelId).toBe("p/deleted");
    expect(r.model?.id).toBe("p/base");
    expect(r.thinkingLevel).toBe("medium");
    expect(r.isOverridden).toBe(false);
  });

  it("builds minimal override diffs and returns undefined when matching default", () => {
    expect(buildModelOverride(agent, models, { modelId: "p/base", thinkingLevel: "medium" })).toBeUndefined();
    expect(buildModelOverride(agent, models, { modelId: "p/base", thinkingLevel: "high" })).toEqual({ thinkingLevel: "high" });
    // toggle モデルでの agent.thinkingLevel(medium) の丸め先(high)と同じなので thinkingLevel は省略
    expect(buildModelOverride(agent, models, { modelId: "p/toggle", thinkingLevel: "high" })).toEqual({ modelId: "p/toggle" });
    expect(buildModelOverride(agent, models, { modelId: "p/toggle", thinkingLevel: "off" })).toEqual({ modelId: "p/toggle", thinkingLevel: "off" });
  });
});
