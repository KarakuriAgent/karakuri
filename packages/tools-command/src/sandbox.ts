// OS の囲い。中身は MXC（macOS の Seatbelt）で、専用の子プロセス（mxc-host.ts）の中で動かす。
// karakuri が強制終了しても、つながりが切れた子プロセスが、動いているコマンドをすべて止めて終わる
import { fork, type ChildProcess } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ContainerRequest } from "@microsoft/mxc-sdk/v1";

export interface SandboxSpec {
  command: string;
  cwd: string;
  env: Record<string, string>;
  readPaths: string[];
  writePaths: string[];
  /** ほかの許可より優先する */
  denyPaths: string[];
  network: boolean;
  timeoutMs: number;
}

export type OutputStream = "stdout" | "stderr";

export interface SandboxProcess {
  done: Promise<{ exitCode: number; timedOut: boolean }>;
  /** 子プロセスもまとめて止める */
  kill(): void;
}

export interface CommandSandbox {
  /** 囲えなければ理由を投げる。道具の一覧を取るときに呼ぶ */
  check(): Promise<void>;
  start(spec: SandboxSpec, onOutput: (chunk: string, stream: OutputStream) => void): Promise<SandboxProcess>;
  /** 動いているものをすべて止める */
  close(): Promise<void>;
}

export type HostRequest = { type: "start"; id: number; request: ContainerRequest } | { type: "kill"; id: number };
export type HostEvent =
  | { type: "started"; id: number }
  | { type: "output"; id: number; stream: OutputStream; chunk: string }
  | { type: "exit"; id: number; exitCode: number; timedOut: boolean }
  | { type: "failed"; id: number; message: string };

interface Job {
  host: ChildProcess;
  onOutput: (chunk: string, stream: OutputStream) => void;
  started: () => void;
  exit: (r: { exitCode: number; timedOut: boolean }) => void;
  fail: (e: Error) => void;
}

const CLOSE_TIMEOUT_MS = 3_000;

const toRequest = (s: SandboxSpec): ContainerRequest => ({
  command: s.command,
  timeoutMs: s.timeoutMs,
  workingDirectory: s.cwd,
  filesystem: { readwritePaths: s.writePaths, readonlyPaths: s.readPaths, deniedPaths: s.denyPaths },
  // localhost とこの Mac の LAN アドレスには、ネットがオンでもつながせない
  network: { egress: { default: s.network ? "allow" : "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
  containment: { type: "seatbelt", config: { nestedPty: true, keychainAccess: false } },
  environment: s.env,
});

export class MxcSandbox implements CommandSandbox {
  private host?: ChildProcess;
  private readonly jobs = new Map<number, Job>();
  private nextId = 1;

  /** 使えるかだけでなく、禁止した場所を本当に読めないことまで確かめる */
  async check(): Promise<void> {
    if (process.platform !== "darwin") throw new Error("コマンド実行は、今は macOS でだけ使えます");
    const dir = await realpath(await mkdtemp(join(tmpdir(), "karakuri-check-")));
    try {
      const secret = join(dir, "secret");
      await writeFile(secret, "x");
      let out = "";
      const p = await this.start(
        { command: `echo ready; cat '${secret}' >/dev/null 2>&1 && echo leaked`, cwd: dir, env: { PATH: "/usr/bin:/bin" }, readPaths: [dir], writePaths: [], denyPaths: [secret], network: false, timeoutMs: 10_000 },
        (c) => (out += c),
      );
      await p.done;
      if (out.trim() !== "ready") throw new Error("囲いが正しく働いていないため、コマンドを実行できません");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async start(spec: SandboxSpec, onOutput: Job["onOutput"]): Promise<SandboxProcess> {
    const host = this.ensureHost();
    const id = this.nextId++;
    let job!: Job;
    const done = new Promise<{ exitCode: number; timedOut: boolean }>((exit, fail) => {
      job = { host, onOutput, started: () => {}, exit, fail };
    });
    const started = new Promise<void>((resolve) => (job.started = resolve));
    this.jobs.set(id, job);
    this.send(host, { type: "start", id, request: toRequest(spec) });
    // 始まる前に失敗したら、done の失敗がここで投げられる
    await Promise.race([started, done]);
    return { done, kill: () => this.jobs.has(id) && this.send(host, { type: "kill", id }) };
  }

  async close(): Promise<void> {
    const host = this.host;
    if (!host) return;
    this.host = undefined;
    const exited = new Promise<void>((r) => host.once("exit", () => r()));
    if (host.connected) host.disconnect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([exited, new Promise<void>((r) => (timer = setTimeout(r, CLOSE_TIMEOUT_MS)))]);
    clearTimeout(timer);
  }

  private send(host: ChildProcess, m: HostRequest): void {
    // 送れないときは、子プロセスが終わったときの処理が失敗を伝える
    if (host.connected) host.send(m, () => {});
  }

  private ensureHost(): ChildProcess {
    if (this.host?.connected) return this.host;
    // .env を読む指定や親の環境変数を引き継がない。detached は、端末の Ctrl-C で片付けの前に死なないように
    const host = fork(fileURLToPath(new URL("./mxc-host.ts", import.meta.url)), [], {
      execArgv: [],
      env: { PATH: "/usr/bin:/bin", ...(process.env.HOME ? { HOME: process.env.HOME } : {}), TMPDIR: tmpdir() },
      detached: true,
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const lost = () => {
      if (this.host === host) this.host = undefined;
      for (const [id, job] of this.jobs) {
        if (job.host !== host) continue;
        this.jobs.delete(id);
        job.fail(new Error("コマンドを動かす子プロセスが終了しました"));
      }
    };
    host.on("message", (e: HostEvent) => {
      const job = this.jobs.get(e.id);
      if (!job) return;
      if (e.type === "started") job.started();
      else if (e.type === "output") job.onOutput(e.chunk, e.stream);
      else {
        this.jobs.delete(e.id);
        if (e.type === "exit") job.exit({ exitCode: e.exitCode, timedOut: e.timedOut });
        else job.fail(new Error(`コマンドを囲いの中で始められませんでした: ${e.message}`));
      }
    });
    host.once("exit", lost);
    host.once("error", lost);
    this.host = host;
    return host;
  }
}
