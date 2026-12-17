import { describe, expect, it } from "vitest";
import { pluginApiUrl } from "../src/lib/plugin-bridge";

const origin = "https://karakuri.example";

describe("plugin bridge api.request path", () => {
  it("stays inside the plugin's own /api", () => {
    expect(pluginApiUrl("demo", "/items?x=1", origin)).toBe("/v1/plugins/demo/api/items?x=1");
    expect(pluginApiUrl("demo", "/", origin)).toBe("/v1/plugins/demo/api/");
    expect(pluginApiUrl("demo", "/a/./b", origin)).toBe("/v1/plugins/demo/api/a/b");
  });

  it("rejects paths that leave it after URL normalization", () => {
    for (const p of [
      "/../settings",
      "/%2e%2e/%2e%2e/%2e%2e/settings",
      "/%2E%2E/%2e%2e",
      "/x\\..\\..\\..\\bots",
      "/..%2f..%2fbots",
      "/..%5c..%5cbots",
      "//evil.example/x",
      "https://evil.example/",
      "items",
      "/a\r\nb",
      42,
    ]) {
      expect(pluginApiUrl("demo", p, origin), String(p)).toBeUndefined();
    }
  });
});
