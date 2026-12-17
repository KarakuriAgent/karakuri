// CLI を子プロセスで動かす
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { invalid, upstream } from "@karakuri/core";

const KEEP_STDERR = 4_000;

/** 自動起動では PATH が短く、~/.local/bin などにある CLI が見つからない */
export function childEnv(extra: string[]): NodeJS.ProcessEnv {
  const path = [process.env.PATH ?? "", ...extra, join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", dirname(process.execPath)].filter(Boolean).join(delimiter);
  return { ...process.env, PATH: path };
}

export function start(label: string, command: string, args: string[], o: { cwd: string; extraPath: string[] }): { child: ChildProcessWithoutNullStreams; stderr: () => string; exited: Promise<number | null> } {
  const child = spawn(command, args, { cwd: o.cwd, env: childEnv(o.extraPath), stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => (err = (err + d).slice(-KEEP_STDERR)));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOENT" ? invalid(`${label} のコマンド '${command}' が見つかりません。フルパスで指定してください`) : upstream(`${label} を起動できません: ${e.message}`)));
    child.on("close", (code) => resolve(code));
  });
  // 待っている間に読み終わらなくても、未処理の失敗にしない
  exited.catch(() => {});
  child.stdin.on("error", () => {});
  return { child, stderr: () => err.trim(), exited };
}

/** 動かして、終わるまで待つ。標準出力は行ごとに渡す */
export async function run(
  label: string,
  command: string,
  args: string[],
  o: { cwd: string; extraPath: string[]; stdin?: string; signal: AbortSignal; onLine?(line: string): void },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  o.signal.throwIfAborted();
  const p = start(label, command, args, o);
  const kill = () => p.child.kill("SIGTERM");
  o.signal.addEventListener("abort", kill, { once: true });
  let out = "";
  let rest = "";
  p.child.stdout.setEncoding("utf8");
  p.child.stdout.on("data", (d: string) => {
    if (out.length < 1_000_000) out += d;
    const lines = (rest + d).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) o.onLine?.(l);
  });
  p.child.stdin.end(o.stdin ?? "");
  try {
    const code = await p.exited;
    if (rest) o.onLine?.(rest);
    o.signal.throwIfAborted();
    return { code, stdout: out, stderr: p.stderr() };
  } finally {
    o.signal.removeEventListener("abort", kill);
  }
}

export const tail = (s: string, n = 500) => (s.length > n ? `…${s.slice(-n)}` : s);
