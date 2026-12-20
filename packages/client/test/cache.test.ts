import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/api";
import { CACHED_MESSAGES, cacheableMessages, cacheKeys } from "../src/cache";

const msg = (id: string): ChatMessage => ({ id, sessionId: "s", role: "user", parts: [{ type: "text", text: id }], meta: {}, createdAt: "2026-01-01T00:00:00Z" });

describe("cache", () => {
  it("leaves out messages that are still being sent", () => {
    expect(cacheableMessages([msg("a"), msg("local-1")]).map((m) => m.id)).toEqual(["a"]);
  });

  it("keeps only the newest messages", () => {
    const all = Array.from({ length: CACHED_MESSAGES + 5 }, (_, i) => msg(`m${i}`));
    const kept = cacheableMessages(all);
    expect(kept).toHaveLength(CACHED_MESSAGES);
    expect(kept[0]!.id).toBe("m5");
    expect(kept.at(-1)!.id).toBe(`m${CACHED_MESSAGES + 4}`);
  });

  it("keeps chats and bots apart", () => {
    expect(cacheKeys.chat("x")).not.toBe(cacheKeys.bot("x"));
  });
});
