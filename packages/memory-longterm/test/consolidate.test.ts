import { describe, expect, it } from "vitest";
import { checkConsolidation, consolidatePrompt, decay, groupFacts } from "../src/consolidate.js";
import type { Fact } from "../src/store.js";

const v = (...xs: number[]) => {
  const a = new Float32Array(xs);
  const n = Math.hypot(...xs);
  return a.map((x) => x / n);
};
const fact = (id: string, x: Partial<Fact> = {}): Fact => ({
  id,
  scope: "user",
  agentId: "bob",
  text: `事実 ${id}`,
  kind: "preference",
  quote: "q",
  sourceMessageId: "m",
  sourceRunId: "r",
  sourceSessionId: "s",
  validFrom: "2026-01-01T00:00:00.000Z",
  dependsOn: [],
  confidence: 0.9,
  recallCount: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  vector: v(1, 0, 0),
  ...x,
});
const NOW = "2026-12-18T00:00:00.000Z";

describe("groupFacts", () => {
  it("groups close facts of the same owner, and facts whose premise ended", async () => {
    const a = fact("a");
    const b = fact("b", { vector: v(1, 0.1, 0) });
    const c = fact("c", { vector: v(0, 1, 0) });
    const d = fact("d", { scope: "agent", agentId: "alice", vector: v(1, 0, 0) });
    const old = fact("old", { validUntil: "2026-06-01T00:00:00.000Z", vector: v(0, 0, 1) });
    const e = fact("e", { dependsOn: ["old"], vector: v(0, 0.2, 1) });
    const current = [a, b, c, d, e];
    const groups = await groupFacts(current, new Map([...current, old].map((f) => [f.id, f])), 0.9);
    expect(groups.map((g) => [g.facts.map((f) => f.id), g.ended.map((f) => f.id)])).toEqual([
      [["a", "b"], []],
      [["e"], ["old"]],
    ]);
  });
});

describe("checkConsolidation", () => {
  const older = fact("f1", { text: "ユーザーは浅煎りが好き" });
  const newer = fact("f2", { text: "ユーザーは深煎りが好き", validFrom: "2026-06-01T00:00:00.000Z" });
  const dup = fact("f3", { text: "ユーザーは浅煎りのコーヒーが好き" });
  const edited = fact("f4", { editedByUser: "2026-07-01T00:00:00.000Z" });
  const g = { facts: [older, newer, dup, edited], ended: [], key: "k" };
  const { ids } = consolidatePrompt(g, "Asia/Tokyo");

  it("merges duplicates and lets the newer fact win", () => {
    const r = checkConsolidation({ actions: [{ op: "merge", keep: "F1", drop: ["F3"] }, { op: "supersede", old: "F1", new: "F2" }] }, g, ids, NOW);
    expect(r.retire).toEqual([{ id: "f3", validUntil: NOW, supersededBy: "f1", reason: "merge" }]);
    // 残す側にした事実は、同じ回で置き換えない
    expect(r.rejected).toHaveLength(1);
    expect(checkConsolidation({ actions: [{ op: "supersede", old: "F1", new: "F2" }] }, g, ids, NOW).retire).toEqual([{ id: "f1", validUntil: newer.validFrom, supersededBy: "f2", reason: "supersede" }]);
  });

  it("refuses an older fact replacing a newer one, edited facts, unknown ids, and expiring without an ended premise", () => {
    const r = checkConsolidation(
      {
        actions: [
          { op: "supersede", old: "F2", new: "F1" },
          { op: "merge", keep: "F1", drop: ["F4"] },
          { op: "supersede", old: "F4", new: "F2" },
          { op: "merge", keep: "F9", drop: ["F1"] },
          { op: "expire", id: "F1" },
          { op: "delete", id: "F1" },
        ],
      },
      g,
      ids,
      NOW,
    );
    expect(r.retire).toEqual([]);
    expect(r.rejected).toHaveLength(6);
    // 終わった前提があれば、期限を付けられる
    const withEnded = { ...g, ended: [fact("x", { validUntil: "2026-05-01T00:00:00.000Z" })] };
    expect(checkConsolidation({ actions: [{ op: "expire", id: "F1" }] }, withEnded, ids, NOW).retire).toEqual([{ id: "f1", validUntil: NOW, reason: "expire" }]);
  });
});

describe("decay", () => {
  it("halves by kind, and never fades decisions", () => {
    const now = new Date(NOW);
    expect(decay("episode", "2026-11-18T00:00:00.000Z", now)).toBeCloseTo(0.5, 2);
    expect(decay("event", "2026-09-19T00:00:00.000Z", now)).toBeCloseTo(0.5, 2);
    expect(decay("preference", "2025-12-18T00:00:00.000Z", now)).toBeCloseTo(0.5, 2);
    expect(decay("decision", "2020-01-01T00:00:00.000Z", now)).toBe(1);
  });
});
