import { describe, expect, it } from "vitest";
import type { BotGroup, BotView, Session } from "../src/api";
import { anyBotBusy, botMark, groupLeads, groupMembers, initialGroupId, saveGroupMain, searchSidebar, sessionAsking } from "../src/sidebar";
import { toolLoginMessage, toolLoginOutcome } from "../src/toolLogin";

const bot = (id: string, name: string, state: Partial<BotView["state"]> = {}, description?: string) =>
  ({ id, name, description, kind: "bot", state: { unread: false, running: false, waiting: 0, ...state } }) as unknown as BotView;
const chat = (id: string, title?: string) => ({ id, title, kind: "chat" }) as unknown as Session;

describe("sidebar search", () => {
  it("finds bots by name or description and chats by title, ignoring case", () => {
    const r = searchSidebar(" Dev ", [bot("a", "Devin"), bot("b", "秘書", {}, "dev の手伝い"), bot("c", "猫")], [chat("1", "DEV メモ"), chat("2", "買い物")]);
    expect(r?.bots.map((b) => b.id)).toEqual(["a", "b"]);
    expect(r?.sessions.map((s) => s.id)).toEqual(["1"]);
  });

  it("treats untitled chats as 新しいチャット and an empty query as no search", () => {
    expect(searchSidebar("新しい", [], [chat("1"), chat("2", "x")])?.sessions.map((s) => s.id)).toEqual(["1"]);
    expect(searchSidebar("  ", [bot("a", "a")], [])).toBeNull();
  });
});

describe("group leads", () => {
  const at = (id: string, groupId: string) => ({ ...bot(id, id), groupId }) as BotView;
  const grp = (id: string, order: number, leadBotId?: string) => ({ id, name: id, order, leadBotId, createdAt: "" }) as BotGroup;
  const bots = [at("m", "main"), at("a", "dev"), at("b", "dev"), at("c", "home"), at("d", "home")];
  const groups = [grp("home", 2, "c"), grp("main", 0), grp("dev", 1, "b"), grp("empty", 3), grp("stale", 4, "a")];

  it("lists leads in group order and skips a bot that is not in the group", () => {
    expect(groupLeads(groups, bots).map((l) => [l.group.id, l.bot.id])).toEqual([["dev", "b"], ["home", "c"]]);
  });

  it("opens the group only for bots not shown at the top", () => {
    expect(["m", "b", "a", undefined].map((id) => initialGroupId(id, groups, bots, "m"))).toEqual([undefined, undefined, "dev", undefined]);
  });

  it("saves the main bot of the chosen group only when it changes", async () => {
    const calls: unknown[] = [];
    const api = { updateSettings: async (b: unknown) => void calls.push(b), updateGroup: async (id: string, b: unknown) => void calls.push([id, b]) } as never;
    const [home, main, dev] = groups;
    await saveGroupMain(api, main, "x", true, "m");
    await saveGroupMain(api, main, "m", true, "m");
    await saveGroupMain(api, main, "x", false, "m");
    await saveGroupMain(api, dev, "a", true, "m"); // b と入れ替える
    await saveGroupMain(api, dev, "a", false, "m");
    await saveGroupMain(api, home, "c", false, "m");
    expect(calls).toEqual([{ mainBotId: "x" }, ["dev", { leadBotId: "a" }], ["home", { leadBotId: null }]]);
  });

  it("puts the lead first in its group", () => {
    expect(groupMembers(groups[2]!, bots, "m").map((b) => b.id)).toEqual(["b", "a"]);
  });
});

describe("bot marks", () => {
  it("shows asking before running, and counts the queue as running", () => {
    expect(botMark([bot("a", "a", { waiting: 2 })], [])).toMatchObject({ asking: false, running: true });
    expect(botMark([bot("a", "a", { running: true })], [{ agentId: "a" }])).toMatchObject({ asking: true, running: false });
    expect(botMark([bot("a", "a", { asking: true, running: true })], [])).toMatchObject({ asking: true, running: false });
  });

  it("shows the error only for unread failures, and hides unread for the open bot", () => {
    expect(botMark([bot("a", "a", { error: "x" })], [])).toMatchObject({ failed: false, unread: false });
    expect(botMark([bot("a", "a", { error: "x", unread: true })], [])).toMatchObject({ failed: true, unread: false });
    expect(botMark([bot("a", "a", { unread: true })], [])).toMatchObject({ failed: false, unread: true });
    expect(botMark([bot("a", "a", { unread: true, error: "x" })], [], true)).toMatchObject({ failed: false, unread: false });
  });

  it("knows which chats are waiting and whether any bot can be stopped", () => {
    expect([sessionAsking("1", [{ sessionId: "1" }]), sessionAsking("2", [{ sessionId: "1" }])]).toEqual([true, false]);
    expect([anyBotBusy([bot("a", "a")]), anyBotBusy([bot("a", "a", { waiting: 1 })])]).toEqual([false, true]);
  });
});

describe("tool login result", () => {
  it("turns the result into a message", () => {
    expect(toolLoginMessage("ok")).toEqual({ text: "ログインしました", kind: "success" });
    expect(toolLoginMessage("denied").kind).toBe("error");
    expect(toolLoginMessage("weird").text).toBe(toolLoginMessage("failed").text);
  });

  it("decides from the state after coming back", () => {
    expect(toolLoginOutcome({ login: { state: "ok" } })).toBe("ok");
    expect(toolLoginOutcome({ login: { state: "required" } })).toBe("failed");
    expect(toolLoginOutcome(undefined)).toBe("failed");
  });
});
