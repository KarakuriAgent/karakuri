import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolProviderRuntime } from "@karakuri/core";
import { commandPrompt, commandTools, type CommandSandbox, type OutputStream, type SandboxSpec } from "../src/index.js";

const none = {} as ToolProviderRuntime;

/** 実際には何も動かさない囲い */
class FakeSandbox implements CommandSandbox {
  specs: SandboxSpec[] = [];
  kills = 0;
  act: (emit: (c: string, s?: OutputStream) => void, spec: SandboxSpec) => Promise<number> = async () => 0;
  check = vi.fn(async () => {});
  close = vi.fn(async () => {});
  async start(spec: SandboxSpec, onOutput: (c: string, s: OutputStream) => void) {
    this.specs.push(spec);
    let kill!: () => void;
    const killed = new Promise<number>((r) => (kill = () => (this.kills++, r(-1))));
    const done = Promise.race([this.act((c, s = "stdout") => onOutput(c, s), spec), killed]).then((exitCode) => ({ exitCode, timedOut: exitCode === -2 }));
    return { done, kill };
  }
}

describe("run_command", () => {
  let root: string;
  let sandbox: FakeSandbox;
  let tools: ReturnType<typeof commandTools>;
  const settings = (raw: Record<string, unknown> = {}) => tools.binding!.parse(raw, "a");
  const run = async (args: object, o: { settings?: Record<string, unknown>; secrets?: Record<string, string>; signal?: AbortSignal; onUpdate?: (r: any) => void } = {}) => {
    const r = await tools.execute(none, "run_command", args, {
      runId: "r", sessionId: "s", callId: "c", agentId: "a",
      settings: o.settings ?? (await settings()),
      agentSecret: async (n) => o.secrets?.[n],
      signal: o.signal, onUpdate: o.onUpdate,
    });
    expect(r.isError).toBeUndefined();
    return (r.content[0] as { text: string }).text;
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    for (const d of ["data", "docs", "repo/sub"]) mkdirSync(join(root, d), { recursive: true });
    sandbox = new FakeSandbox();
    tools = commandTools({ sandbox, workRoot: join(root, "work"), protectedPaths: [join(root, "data")] });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("is not offered when the sandbox does not work", async () => {
    expect((await tools.discover(none, new AbortController().signal)).map((t) => [t.name, t.defaultAction])).toEqual([["run_command", "auto"]]);
    sandbox.check.mockRejectedValue(new Error("だめ"));
    await expect(tools.discover(none, new AbortController().signal)).rejects.toThrow("だめ");
  });

  it("gives the sandbox only what the bot may use", async () => {
    process.env.KARAKURI_TEST_PARENT = "x";
    const s = await settings({ readPaths: [join(root, "docs")], writePaths: [join(root, "repo")], env: [{ name: "A", value: "1" }, { name: "LANG", value: "C" }, { name: "EMPTY", secret: true }] });
    await run({ command: "ls", timeout_seconds: 7 }, { settings: s });
    const [spec] = sandbox.specs;
    expect(spec).toMatchObject({ command: "ls", cwd: join(root, "work/a"), network: false, timeoutMs: 7000 });
    expect(spec!.writePaths.slice(0, 2)).toEqual([join(root, "work/a"), join(root, "repo")]);
    expect(spec!.writePaths[2]).toBe(spec!.env.TMPDIR);
    expect(existsSync(spec!.env.TMPDIR!)).toBe(false);
    expect(spec!.readPaths).toEqual(["/opt/homebrew", join(root, "docs")]);
    expect(spec!.denyPaths).toEqual(expect.arrayContaining([join(root, "data"), expect.stringMatching(/\.ssh$/), expect.stringMatching(/Keychains$/)]));
    expect(Object.keys(spec!.env).filter((k) => k !== "CURL_CA_BUNDLE").sort()).toEqual(["A", "HOME", "LANG", "PATH", "TERM", "TMPDIR"]);
    expect(spec!.env).toMatchObject({ A: "1", LANG: "C", HOME: join(root, "work/a") });
    delete process.env.KARAKURI_TEST_PARENT;
  });

  it("reports output in order with the exit code, without treating failure as an error", async () => {
    sandbox.act = async (emit) => {
      emit("a\n");
      emit("b\n", "stderr");
      emit("c\n");
      return 1;
    };
    expect(await run({ command: "x" })).toMatch(/^a\nb\nc\n\[終了コード 1、\d+\.\d 秒\]$/);
    sandbox.act = async () => 0;
    expect(await run({ command: "x" })).toMatch(/^（出力なし）\n\[終了コード 0/);
    sandbox.act = async () => -2;
    expect(await run({ command: "x", timeout_seconds: 3 })).toContain("制限時間の 3 秒を過ぎたため、止めました");
  });

  it("hides secret values in progress and results", async () => {
    const s = await settings({ env: [{ name: "KEY", secret: true }] });
    const updates: string[] = [];
    sandbox.act = async (emit, spec) => {
      await new Promise((r) => setTimeout(r, 5));
      for (const c of `k=${spec.env.KEY}!`) emit(c);
      emit(`e=${spec.env.KEY}`, "stderr");
      return 0;
    };
    const out = await run({ command: "x" }, { settings: s, secrets: { KEY: "s3cret-value" }, onUpdate: (r) => updates.push(r.content[0].text) });
    expect(sandbox.specs[0]!.env.KEY).toBe("s3cret-value");
    expect(out).toContain("k=[秘密: KEY]!e=[秘密: KEY]");
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.join("\n")).not.toContain("s3c");
  });

  it("accepts output that arrives before the start is acknowledged", async () => {
    const start = sandbox.start.bind(sandbox);
    sandbox.start = async (spec, on) => {
      on("early\n", "stdout");
      await new Promise((r) => setTimeout(r, 5));
      return start(spec, on);
    };
    expect(await run({ command: "x" }, { onUpdate: () => {} })).toContain("early");
  });

  it("refuses places outside the folders and bad arguments before running", async () => {
    symlinkSync(join(root, "docs"), join(root, "repo/link"));
    const s = await settings({ writePaths: [join(root, "repo")] });
    for (const a of [{ command: "x", cwd: "../.." }, { command: "x", cwd: join(root, "docs") }, { command: "x", cwd: join(root, "repo/link") }, { command: "x", cwd: "none" }, { command: " " }, {}, { command: "x", timeout_seconds: 601 }, { command: "x", timeout_seconds: 0 }, { command: "a\0b" }])
      await expect(run(a, { settings: s }), JSON.stringify(a)).rejects.toThrow();
    expect(sandbox.specs).toEqual([]);
    await run({ command: "x", cwd: join(root, "repo/sub") }, { settings: s });
    expect(sandbox.specs[0]!.cwd).toBe(join(root, "repo/sub"));
  });

  it("refuses to run when a folder was swapped for a link", async () => {
    const s = await settings({ writePaths: [join(root, "repo/sub")] });
    renameSync(join(root, "repo/sub"), join(root, "repo/old"));
    symlinkSync(join(root, "data"), join(root, "repo/sub"));
    await expect(run({ command: "x" }, { settings: s })).rejects.toThrow("別の場所");
    expect(sandbox.specs).toEqual([]);
  });

  it("stops on abort, and when the bot is gone", async () => {
    sandbox.act = () => new Promise(() => {});
    const ac = new AbortController();
    const a = run({ command: "x" }, { signal: ac.signal });
    await vi.waitFor(() => expect(sandbox.specs).toHaveLength(1));
    ac.abort();
    expect(await a).toContain("終了コード -1");
    const b = run({ command: "x" });
    await vi.waitFor(() => expect(sandbox.specs).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 5));
    await tools.releaseAgent!("other");
    expect(sandbox.kills).toBe(1);
    await tools.releaseAgent!("a");
    expect(await b).toContain("終了コード -1");
  });

  it("assesses the command in the place it will run", async () => {
    const s = await settings({ commands: [{ exact: "rm -rf x", cwd: join(root, "work/a"), action: "allow" }] });
    mkdirSync(join(root, "work/a/sub"));
    expect(tools.assess!("run_command", { command: "rm -rf x" }, s)).toEqual({ allow: true });
    expect(tools.assess!("run_command", { command: "rm -rf x", cwd: "sub" }, s)).toMatchObject({ atLeast: "ask" });
    expect(tools.assess!("run_command", { command: "rm -rf x", cwd: "none" }, s)).toMatchObject({ atLeast: "ask" });
    expect(tools.assess!("run_command", {}, s)).toBeUndefined();
  });

  it("tells the bot its folders and variable names, but no values", async () => {
    const s = await settings({ readPaths: [join(root, "docs")], env: [{ name: "PLAIN", value: "plain-value" }, { name: "KEY", secret: true }] });
    const provider = { id: "command", kind: "command", enabled: true };
    const prompt = (include: string[], p: object = provider) =>
      commandPrompt({ toolProviders: { get: async () => p } } as never).contribute({ agent: { tools: [{ providerId: "command", include, settings: s }] } } as never);
    const text = await prompt(["run_command"]);
    for (const w of [join(root, "work/a"), join(root, "docs"), "PLAIN", "KEY", "つながらない"]) expect(text).toContain(w);
    expect(text).not.toContain("plain-value");
    expect(await prompt([])).toBeUndefined();
    expect(await prompt(["run_command"], { ...provider, enabled: false })).toBeUndefined();
  });

  it("keeps the folder when a file blocks it", async () => {
    writeFileSync(join(root, "file"), "");
    await expect(settings({ workDir: join(root, "file") })).rejects.toThrow("見つかりません");
  });
});
