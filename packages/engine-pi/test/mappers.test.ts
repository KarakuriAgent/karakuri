import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@karakuri/core";
import { ENGINE_ID, toPiMessages } from "../src/mappers.js";

const makeNativeAssistant = (provider: string, api: string, model: string, content: any[]): ChatMessage => ({
  id: "m1",
  sessionId: "s1",
  role: "assistant",
  parts: [],
  meta: { modelId: `${provider}/${model}`, stopReason: "stop" },
  native: {
    engine: ENGINE_ID,
    payload: {
      role: "assistant",
      provider,
      api,
      model,
      content,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: 1000,
    },
  },
  createdAt: "2026-12-18T00:00:00.000Z",
});

describe("toPiMessages cross-model thinking handling", () => {
  const qwenTarget = { provider: "omlx", api: "openai-completions", id: "Qwen4-35B" };
  const claudeTarget = { provider: "anthropic", api: "anthropic-messages", id: "claude-haiku-5-5" };

  it("keeps thinking blocks when replaying to the same model", () => {
    const msg = makeNativeAssistant("omlx", "openai-completions", "Qwen4-35B", [
      { type: "thinking", thinking: "secret thought", thinkingSignature: "reasoning_content" },
      { type: "text", text: "visible reply" },
    ]);
    const out = toPiMessages([msg], qwenTarget);
    expect(out).toHaveLength(1);
    expect((out[0] as any).content.map((b: any) => b.type)).toEqual(["thinking", "text"]);
  });

  it("drops thinking blocks when switching to a different model without mutating the original message", () => {
    const msg = makeNativeAssistant("omlx", "openai-completions", "Qwen4-35B", [
      { type: "thinking", thinking: "internal reasoning", thinkingSignature: "reasoning_content" },
      { type: "text", text: "visible reply" },
      { type: "toolCall", id: "c1", name: "search", arguments: { q: "x" } },
    ]);
    const out = toPiMessages([msg], claudeTarget);
    expect(out).toHaveLength(1);
    expect((out[0] as any).content.map((b: any) => b.type)).toEqual(["text", "toolCall"]);
    // 元の native.payload は破壊されない
    expect(((msg.native!.payload as any).content as any[]).map((b) => b.type)).toEqual(["thinking", "text", "toolCall"]);
  });

  it("omits cross-model assistant messages that only contained thinking", () => {
    const msg = makeNativeAssistant("omlx", "openai-completions", "Qwen4-35B", [
      { type: "thinking", thinking: "only thinking" },
    ]);
    expect(toPiMessages([msg], claudeTarget)).toEqual([]);
  });

  it("drops thinking from non-native assistant messages when a target model is provided", () => {
    const msg: ChatMessage = {
      id: "m2",
      sessionId: "s1",
      role: "assistant",
      parts: [
        { type: "thinking", text: "old thinking" },
        { type: "text", text: "answer" },
      ],
      meta: { modelId: "omlx/Qwen4-35B", stopReason: "stop" },
      createdAt: "2026-12-18T00:00:00.000Z",
    };
    const out = toPiMessages([msg], claudeTarget);
    expect(out).toHaveLength(1);
    expect((out[0] as any).content).toEqual([{ type: "text", text: "answer" }]);
  });
});
