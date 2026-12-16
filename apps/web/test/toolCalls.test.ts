import { describe, expect, it } from "vitest";
import { argsSummary, toolCallViews } from "../src/chat/toolCalls";

const msg = (id: string, role: string, parts: unknown[], meta = {}) => ({ id, role, parts, meta, sessionId: "s", createdAt: "" }) as any;
const call = (callId: string, name = "t") => ({ type: "toolCall", callId, name, args: {} });
const result = (callId: string, text: string, isError = false) => ({ type: "toolResult", callId, name: "t", isError, content: [{ type: "text", text }] });
const user = (id: string) => msg(id, "user", []);

describe("toolCallViews", () => {
  it("attaches results to the nearest earlier call even when callIds repeat", () => {
    const v = toolCallViews(
      [user("u"), msg("a1", "assistant", [call("0")]), msg("r1", "tool", [result("0", "one")]), msg("a2", "assistant", [call("0")]), msg("r2", "tool", [result("0", "two", true)])],
      [],
      false,
    );
    expect(v.get("a1")).toMatchObject([{ status: "done", content: [{ text: "one" }] }]);
    expect(v.get("a2")).toMatchObject([{ status: "error", content: [{ text: "two" }] }]);
    expect(v.has("r1")).toBe(false);
  });

  it("shows live state only on the last response", () => {
    const ms = [user("u"), msg("a1", "assistant", [call("0")]), msg("a2", "assistant", [call("0"), call("1")])];
    const live = [{ callId: "0", name: "t", done: true, content: [{ type: "text", text: "x" }] } as any];
    const v = toolCallViews(ms, live, true);
    expect(v.get("a1")![0]!.status).toBe("missing");
    expect(v.get("a2")!.map((c) => c.status)).toEqual(["done", "running"]);
    expect(toolCallViews(ms, live, false).get("a2")!.map((c) => c.status)).toEqual(["missing", "missing"]);
    expect(toolCallViews([...ms, user("u2")], [], true).get("a2")!.map((c) => c.status)).toEqual(["missing", "missing"]);
  });

  it("shows a result alone when its call is not loaded", () => {
    expect(toolCallViews([msg("r", "tool", [result("9", "x")])], [], false).get("r")).toMatchObject([{ callId: "9", status: "done" }]);
  });

  it("summarizes arguments", () => {
    expect(argsSummary({ n: 1, q: "東京\n天気" })).toBe("東京");
    expect(argsSummary(null)).toBeUndefined();
  });
});
