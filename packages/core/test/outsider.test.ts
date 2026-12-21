import { describe, expect, it } from "vitest";
import { runOrigin } from "../src/domain/outsider.js";

describe("runOrigin", () => {
  it("names who started the chain", () => {
    expect(runOrigin({ type: "user" })).toBe("user");
    expect(runOrigin({ type: "agent", agentId: "a", name: "A", reply: false })).toBe("bot");
    expect(runOrigin({ type: "channel", pluginId: "p", channelId: "c", senderId: "s", name: "Telegram" })).toBe("channel");
    expect(runOrigin({ type: "event", name: "朝の確認", scheduleId: "s1", instructionBy: "user" })).toBe("schedule");
    // Bot が書いた予定も、きっかけは予定
    expect(runOrigin({ type: "event", name: "朝の確認", scheduleId: "s1", instructionBy: "bot" })).toBe("schedule");
    expect(runOrigin({ type: "event", name: "Tile", pluginId: "demo", instructionBy: "plugin" })).toBe("plugin");
    expect(runOrigin({ type: "event", name: "MCP", providerId: "p", subscriptionId: "x" })).toBe("event");
    expect(runOrigin({ type: "event", name: "MCP", providerId: "p", taskId: "t" })).toBe("event");
  });
});
