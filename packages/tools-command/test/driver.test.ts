import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolProviderRuntime } from "@karakuri/core";
import { commandTools, type CommandSandbox, type OutputStream, type SandboxSpec } from "../src/index.js";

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
    expect((await tools.discover(none, new AbortController().signal)).slice(0, 3).map((t) => [t.name, t.defaultAction])).toEqual([["run_command", "auto"], ["command_output", "allow"], ["command_stop", "allow"]]);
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

  describe("background", () => {
    let feed: (c: string) => void;
    let finish: (code: number) => void;
    const call = async (tool: string, args: object, agentId = "a", max?: number) => {
      const r = await tools.execute(none, tool, args, { runId: "r", sessionId: "s", callId: "c", agentId, settings: await tools.binding!.parse({ env: [{ name: "KEY", secret: true }] }, agentId), agentSecret: async () => "s3cret-value", maxResultTokens: max });
      return (r.content[0] as { text: string }).text;
    };
    const begin = async (agentId = "a") => (await call("run_command", { command: "serve", background: true }, agentId)).match(/job_[0-9a-f]{10}/)![0];

    beforeEach(() => {
      sandbox.act = (emit) => new Promise((r) => ((feed = emit), (finish = r)));
    });

    it("returns at once and reads only what is new", async () => {
      const id = await begin();
      expect(sandbox.specs[0]!.timeoutMs).toBe(24 * 3600_000);
      feed("one s3cret-value\n");
      expect(await call("command_output", { job_id: id })).toBe(`one [秘密: KEY]\n[${id}：実行中]`);
      feed("two\n");
      expect(await call("command_output", { job_id: id })).toBe(`two\n[${id}：実行中]`);
      expect(await call("command_output", { job_id: id })).toContain("新しい出力はありません");
      expect(tools.jobs!.get("a", id).output).toBe("one [秘密: KEY]\ntwo\n");
      finish(2);
      await vi.waitFor(() => expect(tools.jobs!.get("a", id)).toMatchObject({ status: "exited", exitCode: 2 }));
      expect(await call("command_output", {})).toContain(`${id}：終了（終了コード 2）`);
    });

    it("splits long output without losing any", async () => {
      const id = await begin();
      const lines = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
      feed(lines.join("\n"));
      const got: string[] = [];
      for (let more = true; more; ) {
        const t = await call("command_output", { job_id: id }, "a", 1500);
        more = t.includes("もう一度呼ぶ");
        got.push(...t.split("\n").slice(0, -1));
      }
      expect(got).toEqual(lines);
    });

    it("limits how many run at once, also for calls in parallel", async () => {
      const r = await Promise.allSettled(Array.from({ length: 7 }, () => begin()));
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(5);
      await begin("b");
      const id = tools.jobs!.list("a")[0]!.id;
      await call("command_stop", { job_id: id });
      await begin();
    });

    it("keeps bots apart", async () => {
      const id = await begin();
      await expect(call("command_output", { job_id: id }, "b")).rejects.toThrow("見つかりません");
      await expect(call("command_stop", { job_id: id }, "b")).rejects.toThrow("見つかりません");
      expect(() => tools.jobs!.get("b", id)).toThrow();
      expect(tools.jobs!.list("b")).toEqual([]);
      await tools.releaseAgent!("b");
      expect(tools.jobs!.list("a")[0]!.status).toBe("running");
      await tools.releaseAgent!("a");
      expect(tools.jobs!.list("a")[0]!.status).toBe("stopped");
    });

    it("stops everything when the tool is closed, and forgets old records", async () => {
      const id = await begin();
      await tools.close!("command");
      expect(tools.jobs!.get("a", id).status).toBe("stopped");
      for (let i = 0; i < 22; i++) await tools.jobs!.stop("a", await begin());
      expect(tools.jobs!.list("a")).toHaveLength(20);
      await expect(call("command_stop", { job_id: id })).rejects.toThrow("見つかりません");
      vi.useFakeTimers({ now: Date.now() + 2 * 3600_000 });
      expect(tools.jobs!.list("a")).toEqual([]);
      vi.useRealTimers();
    });
  });

  it("runs a script for a schedule, keeping warnings and secrets apart", async () => {
    sandbox.act = async (emit) => {
      emit("out s3cret-");
      emit("warn s3cret-value\n", "stderr");
      emit("value\n");
      return 3;
    };
    const s = await settings({ env: [{ name: "KEY", secret: true }] });
    const ctx = { agentId: "a", settings: s, agentSecret: async () => "s3cret-value", signal: new AbortController().signal };
    expect(await tools.script!.run(none, { command: "x", timeoutMs: 5000 }, ctx)).toEqual({ exitCode: 3, timedOut: false, stdout: "out [秘密: KEY]\n", stderr: "warn [秘密: KEY]\n" });
    expect(sandbox.specs[0]).toMatchObject({ command: "x", cwd: join(root, "work/a"), timeoutMs: 5000 });
    sandbox.act = () => new Promise(() => {});
    const ac = new AbortController();
    const p = tools.script!.run(none, { command: "y", timeoutMs: 5000 }, { ...ctx, signal: ac.signal });
    await vi.waitFor(() => expect(sandbox.specs).toHaveLength(2));
    ac.abort();
    await p;
    expect(sandbox.kills).toBe(1);
    await expect(tools.script!.run(none, { command: "z", cwd: "/", timeoutMs: 5000 }, ctx)).rejects.toThrow("使えるフォルダ");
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
    const text = tools.binding!.describe!("run_command", s)!;
    for (const w of [join(root, "work/a"), join(root, "docs"), "PLAIN", "KEY", "つながらない"]) expect(text).toContain(w);
    expect(text).not.toContain("plain-value");
    expect(tools.binding!.describe!("command_output", s)).toBeUndefined();
  });

  it("keeps the folder when a file blocks it", async () => {
    writeFileSync(join(root, "file"), "");
    await expect(settings({ workDir: join(root, "file") })).rejects.toThrow("見つかりません");
  });
});
