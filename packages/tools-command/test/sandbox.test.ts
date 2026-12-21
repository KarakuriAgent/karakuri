// 本物の囲いの確認（macOS だけ）。MXC の版を上げるときに必ず通すこと
import { execFileSync, fork } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MxcSandbox, type SandboxSpec } from "../src/index.js";

const alive = (mark: string) => {
  try {
    return execFileSync("/usr/bin/pgrep", ["-f", mark], { encoding: "utf8" }).trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};
/** ほかのプロセスと重ならない秒数。sleep の目印にする */
const marker = () => String(50_000_000 + Math.floor(Math.random() * 40_000_000));

describe.skipIf(process.platform !== "darwin")("MxcSandbox", () => {
  const sandbox = new MxcSandbox();
  let root: string;
  let work: string;
  const spec = (command: string, o: Partial<SandboxSpec> = {}): SandboxSpec => ({
    command, cwd: work, env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: work, TMPDIR: join(root, "temp") },
    readPaths: [join(root, "docs")], writePaths: [work, join(root, "temp")], denyPaths: [join(root, "data")], network: false, timeoutMs: 15_000, ...o,
  });
  const run = async (command: string, o: Partial<SandboxSpec> = {}) => {
    let out = "";
    const p = await sandbox.start(spec(command, o), (c) => (out += c));
    return { ...(await p.done), out };
  };
  const ok = async (c: string, o?: Partial<SandboxSpec>) => (await run(c, o)).exitCode === 0;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    work = join(root, "work");
    for (const d of ["work", "temp", "docs", "data", "outside"]) mkdirSync(join(root, d));
    for (const d of ["docs", "data", "outside"]) writeFileSync(join(root, d, "f"), "CANARY");
    symlinkSync(join(root, "outside"), join(work, "out"));
    symlinkSync(join(root, "data"), join(work, "dat"));
    linkSync(join(root, "docs/f"), join(root, "docs/hard"));
  });
  afterAll(async () => {
    await sandbox.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("passes its own check", () => sandbox.check());

  it("keeps files inside the allowed folders", async () => {
    expect(await ok("echo hi > a && cat a && mktemp")).toBe(true);
    expect(await ok(`cat ${root}/docs/f`)).toBe(true);
    for (const c of [`echo x > ${root}/docs/w`, `cat ${root}/outside/f`, `echo x > ${root}/outside/w`, "cat out/f", "echo x > out/w", `ln ${root}/outside/f h && cat h`, `ln ${root}/docs/f h2 && echo x > h2`, `ls ${process.env.HOME}`, "echo x > /tmp/karakuri-sandbox-test"]) expect(await ok(c), c).toBe(false);
    for (const c of [`cat ${root}/data/f`, `ls ${root}/data`, "cat dat/f", `echo x > ${root}/data/w`]) expect(await ok(c, { readPaths: [root], writePaths: [root] }), c).toBe(false);
    expect(readFileSync(join(root, "docs/f"), "utf8")).toBe("CANARY");
  });

  it("blocks the secret files found inside an allowed folder", async () => {
    writeFileSync(join(work, ".env"), "TOKEN=CANARY");
    writeFileSync(join(work, "notes.txt"), "hello");
    const deny = { denyPaths: [join(root, "data"), join(work, ".env")] };
    symlinkSync(join(work, ".env"), join(work, "plain"));
    for (const c of ["cat .env", "cat plain", "cp .env x && cat x", "echo x > .env"]) expect(await ok(c, deny), c).toBe(false);
    expect((await run("ls -a; cat notes.txt", deny)).out).toMatch(/\.env\n[\s\S]*hello$/);
    expect(readFileSync(join(work, ".env"), "utf8")).toBe("TOKEN=CANARY");
  });

  it("hides the parent environment", async () => {
    process.env.KARAKURI_TEST_PARENT = "parent";
    expect((await run("env")).out).not.toContain("KARAKURI_TEST_PARENT");
    delete process.env.KARAKURI_TEST_PARENT;
  });

  it("never reaches servers on this machine", async () => {
    const hits = vi.fn();
    const server = createServer((_, r) => (hits(), r.end("ok")));
    await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
    const port = (server.address() as { port: number }).port;
    const lan = Object.values(networkInterfaces()).flat().find((a) => a?.family === "IPv4" && !a.internal)?.address;
    for (const network of [false, true]) for (const host of ["127.0.0.1", "localhost", ...(lan ? [lan] : [])]) expect(await ok(`curl -s -m 4 http://${host}:${port}/`, { network }), `${network} ${host}`).toBe(false);
    expect(hits).not.toHaveBeenCalled();
    server.close();
  });

  it("cannot start processes outside", async () => {
    const label = `local.karakuri.test.${marker()}`;
    await run(`launchctl submit -l ${label} -- /usr/bin/touch ${root}/outside/escaped`, { network: true });
    await run(`osascript -e 'do shell script "touch ${root}/outside/escaped"'`, { network: true });
    await new Promise((r) => setTimeout(r, 500));
    expect(existsSync(join(root, "outside/escaped"))).toBe(false);
  });

  it("separates the streams and reports the exit code", async () => {
    const seen: string[] = [];
    const p = await sandbox.start(spec("echo あ; echo e >&2; exit 3"), (c, s) => seen.push(`${s}:${c}`));
    expect(await p.done).toEqual({ exitCode: 3, timedOut: false });
    expect(seen.sort()).toEqual(["stderr:e\n", "stdout:あ\n"]);
  });

  it("delivers large output completely", async () => {
    expect((await run("yes 0123456789 | head -c 20000000")).out.length).toBe(20_000_000);
  });

  it("leaves nothing behind after exit, timeout and kill", async () => {
    const m = marker();
    const left = `(nohup sleep ${m} >/dev/null 2>&1 &)`;
    expect(await run(`${left}; echo done`)).toMatchObject({ exitCode: 0, out: "done\n" });
    expect((await run(`${left}; sleep ${m}`, { timeoutMs: 500 })).timedOut).toBe(true);
    const p = await sandbox.start(spec(`${left}; sleep ${m}`), () => {});
    await vi.waitFor(() => expect(alive(`sleep ${m}`)).toBeGreaterThan(0));
    p.kill();
    await p.done;
    await vi.waitFor(() => expect(alive(`sleep ${m}`)).toBe(0), 3000);
  });

  it("stops everything when the server dies", async () => {
    const m = marker();
    const parent = fork(fileURLToPath(new URL("./fixtures/parent.ts", import.meta.url)), [JSON.stringify(spec(`(nohup sleep ${m} &); sleep ${m}`, { timeoutMs: 600_000 }))], { execArgv: ["--import", "tsx"] });
    await new Promise((r) => parent.once("message", r));
    await vi.waitFor(() => expect(alive(`sleep ${m}`)).toBeGreaterThan(0), 5000);
    parent.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(`sleep ${m}`)).toBe(0), 5000);
  }, 20_000);

  it("fails running commands on close, and works again afterwards", async () => {
    const p = await sandbox.start(spec("sleep 60"), () => {});
    const failed = expect(p.done).rejects.toThrow("終了しました");
    await sandbox.close();
    await failed;
    expect(await ok("true")).toBe(true);
  });
});
