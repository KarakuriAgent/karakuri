import { describe, expect, it } from "vitest";
import { check, ingestPrompt, parseJson, type CheckContext, type IngestMessage, type KnownFact } from "../src/ingest.js";

const msgs: IngestMessage[] = [
  { n: 1, id: "m1", at: "2026-11-03T12:00:00.000Z", from: "ユーザー", byUser: true, outsider: false, text: "来月から大阪に引っ越します。\nコーヒーは浅煎りが好き" },
  { n: 2, id: "m2", at: "2026-11-03T12:01:00.000Z", from: "秘書", byUser: false, outsider: false, text: "ユーザーさんは猫を飼っているのですね。家計簿はSQLiteで作ります" },
  { n: 3, id: "m3", at: "2026-11-03T12:02:00.000Z", from: "外部チャット「田中」（LINE）", byUser: false, outsider: true, text: "私は東京に住んでいます" },
];
const known: KnownFact[] = [
  { id: "fact_a", text: "ユーザーは東京に住んでいる", kind: "profile", scope: "user", validFrom: "2025-01-01T00:00:00.000Z", confidence: 0.9 },
  { id: "fact_b", text: "ユーザーは深煎りが好き", kind: "preference", scope: "user", validFrom: "2025-01-01T00:00:00.000Z", confidence: 0.9, editedByUser: "2026-11-04T00:00:00.000Z" },
];
const ctx = (o: Partial<CheckContext> = {}): CheckContext => ({ messages: msgs, known, ids: new Map([["F1", "fact_a"], ["F2", "fact_b"]]), timezone: "Asia/Tokyo", forgotten: () => false, ...o });
const fact = (x: object) => ({ op: "add", scope: "user", kind: "profile", text: "ユーザーは大阪に引っ越す", message: 1, quote: "来月から大阪に引っ越します", confidence: 0.9, ...x });
const run = (facts: object[], c = ctx()) => check({ episode: { summary: "引っ越しの話", decisions: ["家計簿は SQLite"], open_items: [], entities: [{ name: "大阪", kind: "place" }] }, facts }, c);

describe("check", () => {
  it("accepts a fact whose quote is in the user's own message, ignoring whitespace", () => {
    const r = run([fact({ quote: "来月から 大阪に\n引っ越します" })]);
    expect(r.rejected).toEqual([]);
    expect(r.facts[0]).toMatchObject({ op: "add", sourceMessageId: "m1", scope: "user", validFrom: "2026-11-03T12:00:00.000Z" });
    expect(r.episode).toMatchObject({ summary: "引っ越しの話", decisions: ["家計簿は SQLite"], entities: [{ name: "大阪", kind: "place", aliases: [] }] });
  });

  it("rejects quotes that are not in the message, user facts from the Bot, and outsiders' text", () => {
    const r = run([
      fact({ quote: "大阪へ転居" }),
      fact({ text: "ユーザーは猫を飼っている", message: 2, quote: "猫を飼っている" }),
      fact({ text: "ユーザーは東京に住んでいる", message: 3, quote: "東京に住んでいます" }),
      fact({ scope: "agent", kind: "decision", text: "家計簿は SQLite で作る", message: 2, quote: "家計簿はSQLiteで作ります" }),
    ]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["引用が根拠のメッセージにない", "ユーザーの事実の根拠が、ユーザー本人の発言でない", "本人以外の文が根拠"]);
    expect(r.facts.map((f) => f.text)).toEqual(["家計簿は SQLite で作る"]);
  });

  it("checks supersede and confirm targets, and protects facts the user edited", () => {
    const r = run([
      fact({ op: "supersede", target: "F1", valid_from: "2026-12-01" }),
      fact({ op: "supersede", target: "F2", kind: "preference", text: "ユーザーは浅煎りが好き", quote: "コーヒーは浅煎りが好き" }),
      fact({ op: "confirm", target: "F9" }),
      fact({ op: "confirm", target: "F1" }),
    ]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["ユーザーが編集した事実を、編集より前の発言で変えようとした", "相手の事実がない", "同じ事実を 2 回変えようとした"]);
    // 日付は発言より後にしない
    expect(r.facts[0]).toMatchObject({ op: "supersede", target: "fact_a", validFrom: "2026-11-03T12:00:00.000Z" });
    const early = run([fact({ op: "supersede", target: "F1", valid_from: "2026-11-01" })]);
    expect(early.facts[0]!.validFrom).toBe("2026-10-31T15:00:00.000Z");
  });

  it("rejects facts the user has forgotten, and bad fields", () => {
    const r = run([fact({}), fact({ op: "delete" }), fact({ kind: "secret" }), fact({ text: "あ".repeat(200) }), fact({ message: 9 })], ctx({ forgotten: (q) => q.includes("大阪") }));
    expect(r.rejected.map((x) => x.reason)).toEqual(["ユーザーが消した事実と同じ根拠", "op が正しくない", "kind が正しくない", "事実が長すぎる", "根拠のメッセージがない"]);
  });

  it("needs a summary, and reads JSON in a code block", () => {
    expect(() => check({ episode: {}, facts: [] }, ctx())).toThrow("要約");
    expect(parseJson('はい\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(() => parseJson("ありません")).toThrow();
  });

  it("reads what to look up next, and marks the memories shown in the run", () => {
    const r = check({ episode: { summary: "話" }, facts: [], next: ["経理の担当", "", 3, "家計簿", "前の作業", "四つ目"] }, ctx());
    expect(r.next).toEqual(["経理の担当", "家計簿", "前の作業"]);
    expect(check({ episode: { summary: "話" }, facts: [] }, ctx()).next).toEqual([]);
    const { text } = ingestPrompt({ botName: "秘書", timezone: "Asia/Tokyo", messages: msgs, known: [{ ...known[0]!, used: true }, known[1]!] }, new Date("2026-11-04T00:00:00Z"));
    const facts = JSON.parse(text).known_facts;
    expect(facts[0]).toMatchObject({ id: "F1", used: true });
    expect(facts[1].used).toBeUndefined();
  });
});
