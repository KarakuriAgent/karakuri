import { describe, expect, it } from "vitest";
import { ledGroup, shareSummary, shareTargets, workspaceFileUrl, type BotGroup, type BotView } from "../src/index.js";

const groups = [{ id: "main", name: "メイン", order: 0, createdAt: "" }, { id: "g2", name: "別", order: 1, leadBotId: "c", createdAt: "" }] as BotGroup[];
const bots = [["a", "main"], ["b", "main"], ["d", "main"], ["c", "g2"]].map(([id, groupId]) => ({ id, name: `${id}さん`, groupId })) as BotView[];

describe("shared folder", () => {
  it("belongs to the group whose main bot is open", () => {
    expect(bots.map((b) => ledGroup(b, groups, "a")?.id)).toEqual(["main", undefined, undefined, "g2"]);
    expect(ledGroup(bots[0]!, groups)).toBeUndefined();
  });
  it("describes a share and who can be chosen", () => {
    const s = { ownerId: "b", groupId: "main", to: ["d", "gone"], access: "write" as const };
    expect(shareSummary(s, bots)).toBe("bさん → dさん、gone・読み書き");
    expect(shareSummary({ ...s, to: null, access: "read" }, bots)).toBe("bさん → 全員・読むだけ");
    expect(shareTargets(s, bots, "a").map((b) => b.id)).toEqual(["d"]);
  });
  it("opens files of a bot or of a group", () => {
    expect(workspaceFileUrl("a", "x y")).toBe("/v1/agents/a/files/content?path=x%20y");
    expect(workspaceFileUrl({ groupId: "g2" }, "x", true)).toBe("/v1/groups/g2/files/content?path=x&download");
  });
});
