import { describe, expect, it } from "vitest";
import { pluginApiUrl, pluginWsUrl } from "../src/lib/plugin-bridge";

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

describe("plugin bridge ws.open path", () => {
  it("builds a ws(s) URL inside the plugin's own /ws", () => {
    expect(pluginWsUrl("demo", "/vnc", origin)).toBe("wss://karakuri.example/v1/plugins/demo/ws/vnc");
    expect(pluginWsUrl("demo", "/vnc?a=1", "http://localhost:5173")).toBe("ws://localhost:5173/v1/plugins/demo/ws/vnc?a=1");
  });

  it("rejects paths that leave it", () => {
    for (const p of ["/../api/x", "/%2e%2e/%2e%2e/voice", "//evil.example/x", "wss://evil.example/", "vnc", "/a%2fb"]) {
      expect(pluginWsUrl("demo", p, origin), String(p)).toBeUndefined();
    }
  });
});
