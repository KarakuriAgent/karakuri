// Bot の設定から囲いの条件を組み立てて、コマンドを 1 つ動かす
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { invalid } from "@karakuri/core";
import { OutputCapture, SecretMasker, type Secret } from "./output.js";
import type { CommandSandbox, OutputStream } from "./sandbox.js";
import { isInside, userSecretPaths, type CommandSettings } from "./settings.js";

const HOMEBREW = "/opt/homebrew";
/** 囲いの中では macOS の証明書の仕組みに届かず、一部のサイトで curl が失敗するため */
const CA_BUNDLE = `${HOMEBREW}/etc/ca-certificates/cert.pem`;

export interface RunnerOptions {
  sandbox: CommandSandbox;
  protectedPaths: string[];
}

export interface RunRequest {
  command: string;
  cwd: string;
  settings: CommandSettings;
  agentSecret(name: string): Promise<string | undefined>;
  timeoutMs: number;
  onOutput?(): void;
}

export interface Running {
  output: OutputCapture;
  done: Promise<{ exitCode: number; timedOut: boolean; durationMs: number }>;
  kill(): void;
}

/** 実際に動かす場所。囲いの中で読める場所に限る */
export function resolveCwd(raw: unknown, s: CommandSettings): string {
  if (raw !== undefined && raw !== null && typeof raw !== "string") throw invalid("cwd は文字で指定してください");
  let real: string;
  try {
    real = realpathSync(resolve(s.workDir, raw || "."));
    if (!statSync(real).isDirectory()) throw new Error();
  } catch {
    throw invalid(raw ? `cwd のフォルダが見つかりません: ${raw}` : `作業フォルダが見つかりません: ${s.workDir}`);
  }
  if (![s.workDir, ...s.writePaths, ...s.readPaths].some((p) => isInside(real, p))) throw invalid(`cwd は、使えるフォルダの中にしてください: ${raw}`);
  return real;
}

/** 保存した後にリンクへ置き換えられていたら、許可していない場所を開いてしまう */
async function unchanged(paths: string[]): Promise<string[]> {
  for (const p of paths) {
    const real = await realpath(p).catch(() => undefined);
    if (real !== p) throw invalid(`設定したフォルダが${real ? "別の場所を指しています" : "見つかりません"}: ${p}`);
  }
  return paths;
}

/** リンクをたどる前と後の両方を禁止にする */
const bothForms = async (paths: string[]) => [...new Set((await Promise.all(paths.map(async (p) => [p, await realpath(p).catch(() => p)]))).flat())];

export async function startCommand(r: RunRequest, o: RunnerOptions): Promise<Running> {
  const s = r.settings;
  const [writePaths, readPaths] = [await unchanged([s.workDir, ...s.writePaths]), await unchanged(s.readPaths)];
  const secrets: Secret[] = [];
  const own: Record<string, string> = {};
  for (const e of s.env) {
    const value = e.secret ? await r.agentSecret(e.name) : (e.value ?? "");
    if (value === undefined) continue; // まだ値を入れていない
    own[e.name] = value;
    if (e.secret) secrets.push({ name: e.name, value });
  }
  const denyPaths = await bothForms([...o.protectedPaths, ...userSecretPaths()]);

  const temp = await realpath(await mkdtemp(join(tmpdir(), "karakuri-run-")));
  const cleanup = () => rm(temp, { recursive: true, force: true }).catch(() => {});
  const output = new OutputCapture();
  const maskers: Record<OutputStream, SecretMasker> = { stdout: new SecretMasker(secrets), stderr: new SecretMasker(secrets) };
  const push = (text: string) => {
    if (!text) return;
    output.push(text);
    r.onOutput?.();
  };
  const startedAt = Date.now();
  try {
    const p = await o.sandbox.start(
      {
        command: r.command,
        cwd: r.cwd,
        env: {
          LANG: "ja_JP.UTF-8",
          TERM: "dumb",
          ...(existsSync(CA_BUNDLE) ? { CURL_CA_BUNDLE: CA_BUNDLE } : {}),
          ...own,
          PATH: `${HOMEBREW}/bin:${HOMEBREW}/sbin:/usr/bin:/bin:/usr/sbin:/sbin`,
          HOME: s.workDir,
          TMPDIR: temp,
        },
        readPaths: [HOMEBREW, ...readPaths],
        writePaths: [...writePaths, temp],
        denyPaths,
        network: s.network,
        timeoutMs: r.timeoutMs,
      },
      (chunk, stream) => push(maskers[stream].push(chunk)),
    );
    const done = p.done
      .then((e) => ({ ...e, durationMs: Date.now() - startedAt }))
      .finally(async () => {
        push(maskers.stdout.flush());
        push(maskers.stderr.flush());
        await cleanup();
      });
    done.catch(() => {}); // 待つ前に失敗しても、プロセスを落とさない
    return { output, done, kill: p.kill };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
