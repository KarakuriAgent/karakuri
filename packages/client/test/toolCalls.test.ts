import { describe, expect, it } from "vitest";
import { cleanPolicies, describeRule } from "../src/policy";
import { commandOf, argsSummary, showArgs, toolCallViews } from "../src/toolCalls";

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

  it("carries the parts of a result to its card", () => {
    const ui = { blocks: [{ type: "divider" }] };
    const v = toolCallViews([user("u"), msg("a1", "assistant", [call("0")]), msg("r1", "tool", [{ ...result("0", "one"), ui }])], [], false);
    expect(v.get("a1")![0]!.ui).toEqual(ui);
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

  it("hides a reaction once it is on the message, but shows a failed one", () => {
    const ms = [user("u"), msg("a1", "assistant", [call("0", "react")]), msg("a2", "assistant", [call("1", "react"), call("2")])];
    const v = toolCallViews([...ms, msg("r1", "tool", [result("0", "ok")]), msg("r2", "tool", [result("1", "x", true), result("2", "y")])], [], false);
    expect(v.has("a1")).toBe(false);
    expect(v.get("a2")!.map((c) => c.name)).toEqual(["react", "t"]);
  });

  it("shows a result alone when its call is not loaded", () => {
    expect(toolCallViews([msg("r", "tool", [result("9", "x")])], [], false).get("r")).toMatchObject([{ callId: "9", status: "done" }]);
  });

  it("attaches a pending approval to the running call of the same chat", () => {
    const ms = [user("u"), msg("a1", "assistant", [call("0"), call("1")])];
    const approval = (sessionId: string) => ({ id: "x", callId: "1", sessionId, args: {} }) as any;
    expect(toolCallViews(ms, [], true, [approval("s")]).get("a1")!.map((c) => c.pending?.id)).toEqual([undefined, "x"]);
    expect(toolCallViews(ms, [], true, [approval("other")]).get("a1")![1]!.pending).toBeUndefined();
    expect(toolCallViews(ms, [], false, [approval("s")]).get("a1")![1]!.pending).toBeUndefined();
  });

  it("reveals hidden characters in arguments", () => {
    expect(showArgs({ a: "x\u202ey\u200b" })).toBe('{\n  "a": "x\\u202ey\\u200b"\n}');
  });

  it("summarizes arguments", () => {
    expect(argsSummary({ n: 1, q: "東京\n天気" })).toBe("東京");
    expect(argsSummary(null)).toBeUndefined();
  });
});

describe("policies", () => {
  const rule = (arg: string, values: string[]) => ({ when: [{ arg, op: "is" as const, values }], action: "deny" as const });
  it("cleans blank lines but refuses half-written conditions", () => {
    expect(cleanPolicies({ t: { action: "allow", rules: [rule(" id ", ["a ", ""])] } }).t!.rules).toEqual([rule("id", ["a"])]);
    for (const r of [rule("", ["a"]), rule("id", [" "])]) expect(() => cleanPolicies({ t: { action: "allow", rules: [r] } })).toThrow();
    expect(describeRule(rule("id", ["a", "b"]))).toBe("id が a か b なら禁止");
  });
});

describe("commandOf", () => {
  it("shows the whole command without hiding anything", () => {
    expect(commandOf("run_command", { command: "a\n\tb", cwd: "x", background: true })).toEqual({ command: "a\n\tb", cwd: "x", rest: { background: true } });
    expect(commandOf("run_command", { command: "a\rb\u001b[2K‮c" })!.command).toBe("a\\u000db\\u001b[2K\\u202ec");
    expect(commandOf("other", { command: "a" })).toBeUndefined();
    expect(commandOf("run_command", { command: "a", cwd: 1 })).toBeUndefined();
  });
});
