import { describe, expect, it } from "vitest";
import { cleanCommandSettings, isOpenEnded } from "../src/lib/command";

describe("command settings", () => {
  it("drops empty lines and never sends secret values", () => {
    expect(
      cleanCommandSettings({
        workDir: " ", readPaths: ["", " /a ", "/a"], network: true, disabledSafe: ["ls"],
        env: [{ name: " A ", secret: false, value: "1" }, { name: "K", secret: true, value: "leak" }, { name: "", secret: true }],
        commands: [{ prefix: ["docker", "", "build"], action: "allow" }, { prefix: [""], action: "ask" }, { exact: "x", cwd: "/", action: "deny" }],
      }),
    ).toEqual({
      readPaths: ["/a"], writePaths: [], network: true, disabledSafe: ["ls"],
      env: [{ name: "A", secret: false, value: "1" }, { name: "K", secret: true }],
      commands: [{ prefix: ["docker", "build"], action: "allow" }, { exact: "x", cwd: "/", action: "deny" }],
    });
    expect(() => cleanCommandSettings({ env: [{ name: "", secret: false, value: "x" }] })).toThrow();
  });

  it("warns about commands that can run anything", () => {
    expect(isOpenEnded({ prefix: ["python3"], action: "allow" })).toBe(true);
    expect(isOpenEnded({ prefix: ["python3"], action: "ask" })).toBe(false);
    expect(isOpenEnded({ prefix: ["docker"], action: "allow" })).toBe(false);
  });
});
