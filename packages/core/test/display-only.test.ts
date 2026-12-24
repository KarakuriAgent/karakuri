import { expect, it } from "vitest";
import { visibleHistory } from "../src/application/context-window.js";
import type { ChatMessage } from "../src/domain/types.js";

const msg = (id: string, meta: ChatMessage["meta"] = {}): ChatMessage => ({ id, sessionId: "s", role: "assistant", parts: [{ type: "text", text: id }], meta, createdAt: "2026-12-24T00:00:00.000Z" });
const ids = (h: ChatMessage[], startMessageId?: string) => visibleHistory(h, startMessageId ? { startMessageId, trimmedAt: "2026-12-24T00:00:00.000Z" } : undefined).map((m) => m.id);

it("お知らせと通話の記録はモデルに渡さず、切り詰めた先頭がお知らせに変わっても、前の会話を戻さない", () => {
  const h = [msg("old"), msg("start", { notice: true }), msg("call", { call: { event: "started" } }), msg("new")];
  expect(ids(h)).toEqual(["old", "new"]);
  expect(ids(h, "start")).toEqual(["new"]);
  expect(ids(h, "none")).toEqual(["old", "new"]);
});
