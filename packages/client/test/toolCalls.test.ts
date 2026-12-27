import { describe, expect, it } from "vitest";
import { cleanPolicies, describeRule } from "../src/policy";
import { askedView, boldParts, commandOf, argsSummary, quickChoice, showArgs, toolCallViews } from "../src/toolCalls";

const msg = (id: string, role: string, parts: unknown[], meta = {}) => ({ id, role, parts, meta, sessionId: "s", createdAt: "" }) as any;
const call = (callId: string, name = "t") => ({ type: "toolCall", callId, name, args: {} });
const result = (callId: string, text: string, isError = false) => ({ type: "toolResult", callId, name: "t", isError, content: [{ type: "text", text }] });
const user = (id: string) => msg(id, "user", []);

describe("questions", () => {
  it("shows only bold text, and leaves other marks as they are", () => {
    expect(boldParts('読む **2 件**：**"a"**、[x](https://a.example) 2 ** 3')).toEqual([
      { text: "読む ", bold: false }, { text: "2 件", bold: true }, { text: "：", bold: false }, { text: '"a"', bold: true }, { text: "、[x](https://a.example) 2 ** 3", bold: false },
    ]);
  });
  it("turns a single required choice into buttons", () => {
    const f = { name: "a", label: "A", required: true, type: "select" as const, options: [{ value: "x", label: "X" }] };
    const form = (...fields: any[]) => ({ type: "form" as const, message: "", fields });
    expect(quickChoice(form(f))).toEqual(f);
    for (const r of [form(f, f), form({ ...f, required: false }), form({ ...f, options: Array(7).fill(f.options[0]) }), form({ ...f, type: "text" }), { type: "url" as const, message: "", url: "" }]) expect(quickChoice(r)).toBeUndefined();
  });
});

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

  it("carries what the user was asked to its card", () => {
    const q = { from: "メール", type: "form" as const, message: "読む\u202e？", askedAt: "2026-12-27T00:00:00.000Z", endedAt: "2026-12-27T04:00:00.000Z", result: "answered" as const, answers: [{ label: "選択", value: "今回だけ" }, { label: "宛先" }] };
    const v = toolCallViews([user("u"), msg("a1", "assistant", [call("0")]), msg("r1", "tool", [{ ...result("0", "one"), asked: [q] }])], [], false);
    expect(v.get("a1")![0]!.asked).toEqual([q]);
    expect(askedView(q)).toMatchObject({ title: "「メール」からの質問", result: "回答済み", message: "読む\\u202e？", answers: ["選択：今回だけ", expect.stringContaining("残していません")] });
    expect(askedView(q).when).toContain(" → ");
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
