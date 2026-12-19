import { describe, expect, it } from "vitest";
import { normalizeServer, queryOf } from "../src/url";

describe("normalizeServer", () => {
  it("末尾の / を外す", () => {
    expect(normalizeServer(" https://k.example.com/ ")).toBe("https://k.example.com");
  });
  it("http(s) でなければ断る", () => {
    expect(() => normalizeServer("k.example.com")).toThrow();
    expect(() => normalizeServer("javascript:alert(1)")).toThrow();
  });
});

describe("queryOf", () => {
  it("アプリ専用の URL のクエリを読む", () => {
    expect(queryOf("app.karakuri.mobile:/oauth?code=a%2Bb&state=s1")).toEqual({ code: "a+b", state: "s1" });
    expect(queryOf("app.karakuri.mobile:/oauth?error=access_denied&state=x#frag")).toEqual({ error: "access_denied", state: "x" });
    expect(queryOf("app.karakuri.mobile:/oauth")).toEqual({});
  });
});
