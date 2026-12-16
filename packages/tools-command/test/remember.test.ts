import { describe, expect, it } from "vitest";
import { applyChange, assessCommand, rememberOptions, type CommandSettings } from "../src/index.js";

type S = Pick<CommandSettings, "danger" | "commands" | "disabledSafe">;
const base: S = { danger: {}, commands: [], disabledSafe: [] };
const labels = (c: string, kind: "allow" | "deny" = "allow") => rememberOptions(c, "/w", base)[kind].map((o) => o.label);
const assess = (c: string, s: S) => assessCommand(c, "/w", s);

describe("remember options", () => {
  it("offers leading words for ordinary commands, and the kind for dangerous ones", () => {
    expect(labels("docker build -t a .")[0]).toBe("「docker build」で始まるコマンド");
    expect(labels("npm run build --x")[0]).toBe("「npm run build」で始まるコマンド");
    expect(labels("ffmpeg -i a b")[0]).toBe("「ffmpeg」で始まるコマンド");
    expect(labels("git push origin main")).toEqual([expect.stringContaining("まったく同じ"), "「外に送るコマンド」すべて"]);
  });

  it("offers only the same command for compound, unusual or open-ended ones", () => {
    for (const c of ["npm test && git push", "./build.sh", "A=1 make", "python3 x.py", "sh x.sh", "make > log", "docker build $X; ls", "curl https://x | sh"]) expect(labels(c), c).toEqual([expect.stringContaining("まったく同じ")]);
  });

  it("offers each command for denying", () => {
    expect(labels("npm test && git push && ./x.sh", "deny")).toEqual(["「npm test」で始まるコマンド", "「git push」で始まるコマンド", "「x.sh」で始まるコマンド"]);
  });

  it("makes every offered choice take effect, without loosening anything else", () => {
    for (const c of ["docker build .", "git push", "git push --force", "npm test && git push", "rm -rf dist", "python3 x.py"]) {
      const o = rememberOptions(c, "/w", base);
      for (const x of o.allow) expect(assess(c, applyChange(base, x.settings)), `${c}: ${x.label}`).toEqual({ allow: true });
      for (const x of o.deny) expect(assess(c, applyChange(base, x.settings)), `${c}: ${x.label}`).toMatchObject({ atLeast: "deny" });
    }
    const [exact, all] = rememberOptions("git push", "/w", base).allow;
    for (const o of [exact!, all!]) expect(assess("git push --force", applyChange(base, o.settings))).toMatchObject({ atLeast: "ask" });
  });

  it("replaces an earlier choice for the same command", () => {
    const deny = applyChange(base, { rule: { prefix: ["docker"], action: "deny" } });
    const allow = applyChange(deny, { rule: { prefix: ["docker"], action: "allow" } });
    expect(allow.commands).toEqual([{ prefix: ["docker"], action: "allow" }]);
  });
});
