// Bot の設定から囲いの条件を組み立てて、コマンドを 1 つ動かす
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { invalid, type SkillAccess } from "@karakuri/core";
import { OutputCapture, SecretMasker, type Secret } from "./output.js";
import type { CommandSandbox, OutputStream } from "./sandbox.js";
import { isInside, userSecretPaths, type CommandSettings } from "./settings.js";
import { findSecretFiles } from "./walk.js";

const HOMEBREW = "/opt/homebrew";
/** 囲いの中では macOS の証明書の仕組みに届かず、一部のサイトで curl が失敗するため */
const CA_BUNDLE = `${HOMEBREW}/etc/ca-certificates/cert.pem`;

export interface RunnerOptions {
  sandbox: CommandSandbox;
  protectedPaths: string[];
  skillsDir?: string;
}

export interface RunRequest {
  command: string;
  cwd: string;
  settings: CommandSettings;
  agentSecret(name: string): Promise<string | undefined>;
  timeoutMs: number;
  skills?: SkillAccess;
  onOutput?(): void;
  /** 秘密を伏せた後の出力を、種類を分けて受け取る */
  onChunk?(text: string, stream: OutputStream): void;
}

export interface Running {
  output: OutputCapture;
  done: Promise<{ exitCode: number; timedOut: boolean; durationMs: number }>;
  kill(): void;
}

/** 実際に動かす場所。囲いの中で読める場所に限る */
export function resolveCwd(raw: unknown, s: CommandSettings, skillPaths: string[] = []): string {
  if (raw !== undefined && raw !== null && typeof raw !== "string") throw invalid("cwd は文字で指定してください");
  let real: string;
  try {
    real = realpathSync(resolve(s.workDir, raw || "."));
    if (!statSync(real).isDirectory()) throw new Error();
  } catch {
    throw invalid(raw ? `cwd のフォルダが見つかりません: ${raw}` : `作業フォルダが見つかりません: ${s.workDir}`);
  }
  if (![s.workDir, ...s.writePaths, ...s.readPaths, ...skillPaths].some((p) => isInside(real, p))) throw invalid(`cwd は、使えるフォルダの中にしてください: ${raw}`);
  return real;
}

/** 保存した後にリンクへ置き換えられていたら、許可していない場所を開いてしまう */
export async function unchanged(paths: string[]): Promise<string[]> {
  for (const p of paths) {
    const real = await realpath(p).catch(() => undefined);
    if (real !== p) throw invalid(`設定したフォルダが${real ? "別の場所を指しています" : "見つかりません"}: ${p}`);
  }
  return paths;
}

/** リンクをたどる前と後の両方を禁止にする */
export const bothForms = async (paths: string[]) => [...new Set((await Promise.all(paths.map(async (p) => [p, await realpath(p).catch(() => p)]))).flat())];

/**
 * スキルを読ませるために、置き場所を含む禁止の場所を「置き場所を除く中身のすべて」に分ける。
 * ここで並べた後にできたファイルは入らないが、許可していない場所は、囲いの既定で読めない。
 */
async function exceptSkills(paths: string[], skillsDir: string): Promise<string[]> {
  const split = async (p: string): Promise<string[]> => {
    if (!isInside(skillsDir, p)) return [p];
    if (isInside(p, skillsDir)) return [];
    return (await Promise.all((await readdir(p)).map((n) => split(join(p, n))))).flat();
  };
  // リンクの形のままだと丸ごと禁止に戻るので、たどった先だけで比べる
  return (await Promise.all(paths.map(async (p) => {
    const real = await realpath(p).catch(() => p);
    return isInside(skillsDir, real) ? split(real) : [p];
  }))).flat();
}

export async function startCommand(r: RunRequest, o: RunnerOptions): Promise<Running> {
  const s = r.settings;
  const [writePaths, readPaths] = [await unchanged([s.workDir, ...s.writePaths]), await unchanged(s.readPaths)];
  const skillPaths = r.skills?.readPaths ?? [];
  const skillsDir = skillPaths.length && o.skillsDir ? await realpath(o.skillsDir) : undefined;
  // 保存した後で、データの置き場所を変えたとき
  const wide = skillsDir && [...writePaths, ...readPaths].find((p) => isInside(skillsDir, p));
  if (wide) throw invalid(`karakuri のデータを含むフォルダが、使えるフォルダに入っています。Bot の設定から外してください: ${wide}`);
  const secrets: Secret[] = [];
  const own: Record<string, string> = {};
  for (const e of s.env) {
    const value = e.secret ? await r.agentSecret(e.name) : (e.value ?? "");
    if (value === undefined) continue; // まだ値を入れていない
    own[e.name] = value;
    if (e.secret) secrets.push({ name: e.name, value });
  }
  const protectedPaths = skillsDir ? await exceptSkills(o.protectedPaths, skillsDir) : o.protectedPaths;
  const always = await bothForms([...protectedPaths, ...userSecretPaths()]);
  // 許可したフォルダの中の .env や鍵。スキルは karakuri が置いたものなので探さない
  const denyPaths = [...always, ...(await findSecretFiles([...writePaths, ...readPaths], always))];

  const temp = await realpath(await mkdtemp(join(tmpdir(), "karakuri-run-")));
  const cleanup = () => rm(temp, { recursive: true, force: true }).catch(() => {});
  const output = new OutputCapture();
  const maskers: Record<OutputStream, SecretMasker> = { stdout: new SecretMasker(secrets), stderr: new SecretMasker(secrets) };
  const push = (text: string, stream: OutputStream) => {
    if (!text) return;
    output.push(text);
    r.onChunk?.(text, stream);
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
          PATH: `${r.skills?.bin ? `${r.skills.bin}:` : ""}${HOMEBREW}/bin:${HOMEBREW}/sbin:/usr/bin:/bin:/usr/sbin:/sbin`,
          HOME: s.workDir,
          TMPDIR: temp,
        },
        readPaths: [HOMEBREW, ...readPaths, ...skillPaths],
        writePaths: [...writePaths, temp],
        denyPaths,
        network: s.network,
        timeoutMs: r.timeoutMs,
      },
      (chunk, stream) => push(maskers[stream].push(chunk), stream),
    );
    const done = p.done
      .then((e) => ({ ...e, durationMs: Date.now() - startedAt }))
      .finally(async () => {
        push(maskers.stdout.flush(), "stdout");
        push(maskers.stderr.flush(), "stderr");
        await cleanup();
      });
    done.catch(() => {}); // 待つ前に失敗しても、プロセスを落とさない
    return { output, done, kill: p.kill };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
