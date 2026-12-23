import { sanitizeCard } from "@karakuri/core";
import { describe, expect, it } from "vitest";
import { isSafeImageUrl, sanitizeUiPage } from "../src/index.js";

describe("sanitizeUiPage", () => {
  it("rejects pages that are not { blocks: [...] }", () => {
    expect(() => sanitizeUiPage(undefined)).toThrow();
    expect(() => sanitizeUiPage({ blocks: "x" })).toThrow();
  });

  it("keeps known blocks and drops unknown ones and broken parts", () => {
    const page = sanitizeUiPage({
      blocks: [
        { type: "text", text: "a", style: "loud" },
        { type: "script", code: "x" },
        { type: "list", items: [{ title: "t", badge: { text: "b", tone: "pink" }, action: "open" }, { subtitle: "no title" }] },
        { type: "buttons", buttons: [{ label: "", action: "x" }] },
        { type: "stats", items: [{ label: "n", value: 3 }] },
        { type: "toggle", label: "on", value: "yes", action: "t" },
        { type: "form", id: "f", fields: [{ name: "bad name", label: "x", type: "text" }, { name: "k", label: "K", type: "color" }, { name: "s", label: "S", type: "select", options: [{ value: "a", label: "A" }, 1] }], submit: { label: "送る", action: "save" } },
      ],
    });
    expect(page.blocks).toEqual([
      { type: "text", text: "a" },
      { type: "list", items: [{ title: "t", badge: { text: "b" }, action: "open" }] },
      { type: "stats", items: [{ label: "n", value: "3" }] },
      { type: "toggle", label: "on", value: false, action: "t" },
      { type: "form", id: "f", fields: [{ name: "s", label: "S", type: "select", options: [{ value: "a", label: "A" }] }], submit: { label: "送る", action: "save" } },
    ]);
  });

  it("caps the number of blocks, counting the ones inside cards", () => {
    const cards = Array.from({ length: 150 }, () => ({ type: "card", blocks: [{ type: "divider" }] }));
    const page = sanitizeUiPage({ blocks: cards });
    const count = (bs: any[]): number => bs.reduce((n, b) => n + 1 + (b.type === "card" ? count(b.blocks) : 0), 0);
    expect(count(page.blocks)).toBe(200);
  });

  it("shows only https and data:image pictures", () => {
    expect(isSafeImageUrl("https://example.com/a.png")).toBe(true);
    expect(isSafeImageUrl("data:image/png;base64,AAAA")).toBe(true);
    expect(isSafeImageUrl("http://example.com/a.png")).toBe(false);
    expect(isSafeImageUrl("data:text/html,<b>")).toBe(false);
    expect(isSafeImageUrl("javascript:alert(1)")).toBe(false);
  });

  it("keeps the host-drawn tool settings on pages only", () => {
    const b = { type: "toolAccess", tools: ["a", {}, "b"], policies: { a: "allow" } };
    expect(sanitizeUiPage({ blocks: [b, { type: "toolAccess" }] }).blocks).toEqual([{ type: "toolAccess", tools: ["a", "b"] }, { type: "toolAccess" }]);
    expect(sanitizeCard({ blocks: [{ type: "text", text: "x" }, b] }).blocks).toEqual([{ type: "text", text: "x" }]);
  });
});
