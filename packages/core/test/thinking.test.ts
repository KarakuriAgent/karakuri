import { describe, expect, it } from "vitest";
import { allowedThinkingLevels, closestThinkingLevel, type ModelConfig } from "../src/domain/types.js";

const model = (modelId: string, extra: Partial<ModelConfig> = {}) => ({ modelId, reasoning: true, ...extra });

describe("allowedThinkingLevels", () => {
  it("思考を止められない Claude ではオフを選べない", () => {
    expect(allowedThinkingLevels(model("claude-opus-5-5"))).not.toContain("off");
    expect(allowedThinkingLevels(model("claude-fable-5-2"))).not.toContain("off");
    expect(closestThinkingLevel(model("claude-opus-5-5"), "off")).toBe("minimal");
  });

  it("止められるモデルではオフを選べる", () => {
    for (const id of ["claude-opus-5", "claude-sonnet-4-7", "claude-haiku-5-5", "qwen3-32b"]) {
      expect(allowedThinkingLevels(model(id))).toContain("off");
    }
  });

  it("一覧の API の答え（adaptiveThinkingOnly）を名前より優先する", () => {
    expect(allowedThinkingLevels(model("claude-opus-5-5", { compat: { adaptiveThinkingOnly: false } }))).toContain("off");
  });
});
