import { describe, expect, it } from "vitest";
import { fieldVisible, hasSettingsTab, formInitialValues, formMissing, formSubmitValues, isPageChanged, isSafeImageUrl, refreshMs, type UiField } from "../src";

const fields: UiField[] = [
  { name: "mode", label: "方式", type: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
  { name: "host", label: "接続先", type: "url", required: true, when: { field: "mode", value: "b" } },
  { name: "key", label: "鍵", type: "secret" },
  { name: "tags", label: "タグ", type: "list" },
  { name: "on", label: "有効", type: "boolean" },
  { name: "n", label: "数", type: "number", defaultValue: 3 },
];

describe("parts pages", () => {
  it("polls only when the page asks for it, and never faster than 5 seconds", () => {
    expect(refreshMs(undefined)).toBeUndefined();
    expect(refreshMs({})).toBeUndefined();
    expect(refreshMs({ refreshSeconds: 0 })).toBeUndefined();
    expect(refreshMs({ refreshSeconds: 1 })).toBe(5000);
    expect(refreshMs({ refreshSeconds: 30 })).toBe(30_000);
  });

  it("reloads only for its own page", () => {
    const e = { event: { type: "plugin.page.changed", pluginId: "p", pageId: "x" } } as const;
    expect(isPageChanged(e, "p", "x")).toBe(true);
    expect(isPageChanged(e, "p", "y")).toBe(false);
    expect(isPageChanged("ready", "p", "x")).toBe(false);
    expect(isPageChanged({ agentId: "a", event: { type: "memory.updating" } }, "p", "x")).toBe(false);
  });

  it("starts forms from the given values or the defaults, and never from a secret", () => {
    expect(formInitialValues(fields, { key: "leak", tags: ["x"] })).toEqual({ mode: "a", tags: ["x"], on: false, n: 3 });
  });

  it("asks for required fields only while they are shown, and sends only what is shown", () => {
    const values = { mode: "a", host: "", key: "", tags: ["x", " "], on: true, n: 3 };
    expect(fieldVisible(fields[1]!, values)).toBe(false);
    expect(formMissing(fields, values)).toBe(false);
    expect(formMissing(fields, { ...values, mode: "b" })).toBe(true);
    expect(formSubmitValues(fields, values)).toEqual({ mode: "a", tags: ["x"], on: true, n: 3 });
    expect(formSubmitValues(fields, { ...values, mode: "b", host: "https://h", key: "s" })).toEqual({ mode: "b", host: "https://h", key: "s", tags: ["x"], on: true, n: 3 });
  });

  it("shows a settings tab for HTML with an entry, or for parts", () => {
    expect(hasSettingsTab({})).toBe(false);
    expect(hasSettingsTab({ ui: { pages: [], settingsTab: { label: "x" } } })).toBe(false);
    expect(hasSettingsTab({ ui: { pages: [], settingsTab: { label: "x" } }, uiEntries: { pages: {}, settingsTab: "a.html" } })).toBe(true);
    expect(hasSettingsTab({ ui: { pages: [], settingsTab: { label: "x", kind: "parts" } } })).toBe(true);
  });

  it("shows only https and data:image pictures", () => {
    expect(isSafeImageUrl("https://example.com/a.png")).toBe(true);
    expect(isSafeImageUrl("data:image/png;base64,AA")).toBe(true);
    expect(isSafeImageUrl("http://example.com/a.png")).toBe(false);
    expect(isSafeImageUrl("javascript:alert(1)")).toBe(false);
  });
});
