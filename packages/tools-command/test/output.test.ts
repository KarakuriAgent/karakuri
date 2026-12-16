import { describe, expect, it } from "vitest";
import { OutputCapture, SecretMasker } from "../src/index.js";

const mask = (chunks: string[], ...values: string[]) => {
  const m = new SecretMasker(values.map((value, i) => ({ name: `S${i}`, value })));
  return chunks.map((c) => m.push(c)).join("") + m.flush();
};

describe("SecretMasker", () => {
  it("replaces values however the output is split", () => {
    const text = "a=topsecret-1 b=topsecret-1topsecret-1\ntopsecret-";
    const want = "a=[秘密: S0] b=[秘密: S0][秘密: S0]\ntopsecret-";
    expect(mask([text], "topsecret-1")).toBe(want);
    expect(mask([...text], "topsecret-1")).toBe(want);
    for (let i = 0; i < text.length; i++) expect(mask([text.slice(0, i), text.slice(i)], "topsecret-1")).toBe(want);
  });

  it("never emits part of a value before it is complete", () => {
    const m = new SecretMasker([{ name: "K", value: "topsecret-1" }]);
    expect(m.push("x topsec")).toBe("x ");
    expect(m.push("ond ")).toBe("topsecond ");
    expect(m.push("plain")).toBe("plain");
  });

  it("prefers the longer of overlapping values", () => {
    const text = "12345678 12345678-long 12345678-lo";
    for (const chunks of [[text], [...text]]) expect(mask(chunks, "12345678", "12345678-long")).toBe("[秘密: S0] [秘密: S1] [秘密: S0]-lo");
    expect(mask([..."xabcdefghijk"], "abcdefgh", "xabcdefghZ")).toBe("x[秘密: S0]ijk");
  });

  it("ignores short values and surrounding whitespace", () => {
    expect(mask(["abc topsecret-1"], "abc", "topsecret-1\n")).toBe("abc [秘密: S1]");
    expect(mask(["abc"], "", "   ")).toBe("abc");
  });
});

describe("OutputCapture", () => {
  it("keeps the head and the tail", () => {
    const c = new OutputCapture();
    c.push("HEAD\n");
    for (let i = 0; i < 400; i++) c.push("x".repeat(10_000));
    c.push("\nTAIL");
    const t = c.text();
    expect(t.length).toBeLessThanOrEqual(1_000_000);
    expect(t.startsWith("HEAD\n")).toBe(true);
    expect(t.endsWith("\nTAIL")).toBe(true);
    expect(t).toContain("途中の 3,010,010 文字");
    expect(c.last(4)).toBe("TAIL");
    // 続きを順に読むと、残っている分がすべて一度ずつ読める
    let at = 0;
    let read = "";
    while (at < c.total) {
      const p = c.since(at);
      const part = p.text.slice(0, 70_001);
      expect(part.length).toBeGreaterThan(0);
      read += part;
      at = p.at + part.length;
    }
    expect(read.startsWith("HEAD\n") && read.endsWith("\nTAIL")).toBe(true);
    expect(read.length).toBeGreaterThanOrEqual(990_000);
    expect(c.since(c.total)).toEqual({ text: "", at: c.total });
  });

  it("returns short output as is", () => {
    const c = new OutputCapture();
    c.push("ab");
    c.push("cd");
    expect([c.text(), c.last(3), c.last(10)]).toEqual(["abcd", "bcd", "abcd"]);
    expect(c.since(1)).toEqual({ text: "bcd", at: 1 });
  });
});
