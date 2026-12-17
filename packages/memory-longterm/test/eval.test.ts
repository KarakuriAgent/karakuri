import { describe, expect, it } from "vitest";
import { attachedIds, parseGenerated, parseJudge, percentile, report, scoreAttached, summarize, templatedItems, type EpisodeSource, type EvalItem, type ItemResult } from "../src/eval.js";

const eps: EpisodeSource[] = [
  { runId: "r1", agentId: "alice", botName: "秘書", at: "2026-12-16T03:00:00.000Z", summary: "経理は経理マンに聞くと決めた", decisions: [] },
  { runId: "r2", agentId: "alice", botName: "秘書", at: "2026-12-16T05:00:00.000Z", summary: "X のアカウントを教えた", decisions: [] },
  { runId: "r3", agentId: "bob", botName: "開発", at: "2026-12-17T01:00:00.000Z", summary: "家計簿の DB を SQLite にした", decisions: ["SQLite"] },
];

describe("問題集", () => {
  it("makes temporal, update and distract items from the index", () => {
    const items = templatedItems({
      episodes: eps,
      facts: [
        { id: "f1", agentId: "bob", text: "家計簿の DB は MySQL", runId: "r0", supersededBy: "f2" },
        { id: "f2", agentId: "bob", text: "家計簿の DB は SQLite", runId: "r3" },
      ],
      timezone: "Asia/Tokyo",
      distractAgentId: "chat",
      now: new Date("2026-12-18T00:00:00Z"),
    });
    const temporal = items.filter((x) => x.kind === "temporal");
    expect(temporal.map((x) => [x.agentId, x.question, x.expect.runs])).toEqual([
      ["bob", "12月17日に何の話をしたっけ？", ["r3"]],
      ["alice", "12月16日に何の話をしたっけ？", ["r1", "r2"]],
    ]);
    expect(items.find((x) => x.kind === "update")).toMatchObject({ agentId: "bob", expect: { facts: ["f2"], runs: ["r3"], notFacts: ["f1"] }, checked: false });
    expect(items.filter((x) => x.kind === "distract").every((x) => x.checked && x.agentId === "chat")).toBe(true);
  });

  it("reads generated items and drops ones that point at unknown runs", () => {
    const reply = JSON.stringify({
      single: [{ run: "r1", question: "経理って誰に聞くんだっけ", answer: "経理マン" }, { run: "nope", question: "x" }],
      multi: [{ runs: ["r1", "r3"], question: "決めたことを全部", answer: "経理マン、SQLite" }, { runs: ["r1"], question: "1 つだけ" }],
      abstain: [{ question: "ジムの会費はいくら？" }],
    });
    const items = parseGenerated(`\`\`\`json\n${reply}\n\`\`\``, eps, "chat");
    expect(items.map((x) => [x.kind, x.agentId, x.expect.runs ?? []])).toEqual([
      ["single", "alice", ["r1"]],
      ["multi", "alice", ["r1", "r3"]],
      ["abstain", "chat", []],
    ]);
    expect(items.every((x) => !x.checked)).toBe(true);
  });
});

describe("採点", () => {
  const item = (x: Partial<EvalItem>): EvalItem => ({ id: "i", kind: "single", agentId: "a", question: "q", expect: { runs: ["r1"] }, checked: true, ...x });

  it("reads the IDs of attached records", () => {
    expect(attachedIds("会話から…\n- [fact_1] ユーザーは…\n- [run_2] 2026-12-16 …\nrun_2 の全文は read_memory で読めます。")).toEqual(["fact_1", "run_2"]);
    expect(attachedIds(undefined)).toEqual([]);
  });

  it("passes when an expected record is attached and nothing forbidden is", () => {
    expect(scoreAttached(item({}), ["r1", "x"]).pass).toBe(true);
    expect(scoreAttached(item({}), ["x"])).toMatchObject({ pass: false, attached: true });
    expect(scoreAttached(item({ kind: "update", expect: { facts: ["f2"], notFacts: ["f1"] } }), ["f2", "f1"])).toMatchObject({ pass: false, wrong: ["f1"] });
    expect(scoreAttached(item({ kind: "distract", expect: {} }), []).pass).toBe(true);
    expect(scoreAttached(item({ kind: "abstain", expect: {} }), ["r1"]).pass).toBe(false);
  });

  it("summarizes by kind with latency percentiles", () => {
    const r = (kind: EvalItem["kind"], pass: boolean, ms: number, tool?: boolean, correct?: boolean): ItemResult => ({
      item: item({ kind }),
      auto: { pass, hits: [], wrong: [], attached: !pass, ms },
      ...(tool === undefined ? {} : { tool: { hit: tool, ms: 1 } }),
      ...(correct === undefined ? {} : { answer: { correct, text: "", reason: "" } }),
    });
    const s = summarize([r("single", true, 30, true, true), r("single", false, 140, false, false), r("distract", true, 10), r("abstain", false, 200, undefined, true)]);
    expect(s).toMatchObject({ total: 4, autoRecall: 0.5, autoRestraint: 0.5, toolRecallAt5: 0.5, accuracy: 2 / 3, latency: { p50: 30, p95: 200, max: 200 } });
    expect(s.byKind.map((k) => [k.kind, k.n, k.autoPass])).toEqual([["single", 2, 0.5], ["abstain", 1, 0], ["distract", 1, 1]]);
    expect(report(s)).toContain("| 1 つの会話の中の事実 | 2 | 50% | 50% | 50% |");
    expect(percentile([], 95)).toBe(0);
    expect(parseJudge('{"correct": true, "reason": "要点が合う"}')).toEqual({ correct: true, reason: "要点が合う" });
  });
});
