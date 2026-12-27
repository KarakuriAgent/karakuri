// Bot ごとの設定：使えるフォルダ・ネット・環境変数・コマンドの扱い
import { createHash } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { invalid, type SharedAccess } from "@karakuri/core";
import { z } from "zod";
import { DANGER_KINDS } from "./catalog.js";

export const MAX_RULES = 500;

const action = z.enum(["allow", "auto", "ask", "deny"]);
const path = z.string().trim().min(1).max(1000);

/** 囲いの働きや、どのプログラムが動くかを変えられるものは、ユーザーにも決めさせない */
const RESERVED_ENV = /^(PATH|HOME|TMPDIR|PWD|BASH_ENV|ENV|DYLD_.*|MXC_.*)$/i;

const schema = z.strictObject({
  workDir: path.optional(),
  readPaths: z.array(path).max(50).default([]),
  writePaths: z.array(path).max(50).default([]),
  network: z.boolean().default(false),
  env: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "環境変数の名前は英数字と _ で指定してください").refine((n) => !RESERVED_ENV.test(n), "この環境変数は指定できません"),
        secret: z.boolean().default(false),
        value: z.string().max(10_000).optional(),
      }),
    )
    .max(100)
    .default([]),
  danger: z.partialRecord(z.enum(DANGER_KINDS), action).default({}),
  commands: z
    .array(
      z.union([
        z.strictObject({ prefix: z.array(z.string().min(1).max(200)).min(1).max(10), action }),
        z.strictObject({ exact: z.string().min(1).max(20_000), cwd: path, action }),
      ]),
    )
    .max(MAX_RULES)
    .default([]),
  /** 最初から許可している「読むだけの定番」のうち、外したもの */
  disabledSafe: z.array(z.string()).max(100).default([]),
});

export type CommandSettings = z.infer<typeof schema> & { workDir: string };
export type CommandRule = CommandSettings["commands"][number];

export interface SettingsOptions {
  /** 作業フォルダの既定の親 */
  workRoot?: string;
  /** どの設定でも触れない場所 */
  protectedPaths: string[];
  /** スキルの置き場所。この上の階層も指定できない（スキルを動かせてしまい、データの新しいファイルも読めるため） */
  skillsDir?: string;
}

/** 囲いでも常に禁止にする、ユーザーの秘密の置き場所 */
export const userSecretPaths = (home = homedir()) => [".ssh", ".aws", ".gnupg", ".config/gh", "Library/Keychains"].map((p) => join(home, p));

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
/** macOS のファイル名は、大文字と小文字を区別しない */
const fold = (p: string) => p.normalize("NFC").toLowerCase();
export const isInside = (child: string, parent: string) => inside(fold(child), fold(parent));

/** Bot どうしの共有フォルダの名前。Bot の作業フォルダと並べて置くので、Bot には使わせない */
export const SHARED_DIR = "_shared";

/** 作業フォルダを自動で作る場所 */
export const defaultWorkRoot = () => join(homedir(), "karakuri-work");

/** 今その Bot が触れる共有を、使えるフォルダに足す。設定には残さない */
export const withShares = (s: CommandSettings, x: SharedAccess | undefined): CommandSettings =>
  x ? { ...s, readPaths: [...s.readPaths, ...x.read], writePaths: [...s.writePaths, ...x.write] } : s;

/** 道具の説明に足す。どの共有があるかは書かない（共有のたびに説明が変わると、キャッシュが消えるため） */
export const SHARED_NOTE = "- ほかの Bot から共有されたと伝えられたパスも、許された範囲で使える";

/** Bot の ID には / などが入る。フォルダ名に使えない文字を置き換え、重ならないようにする */
export function workDirName(agentId: string): string {
  const safe = agentId.replace(/[^A-Za-z0-9_-]/g, "_");
  return safe === agentId && safe !== SHARED_DIR ? safe : `${safe}_${createHash("sha256").update(agentId).digest("hex").slice(0, 8)}`;
}

async function folder(raw: string, o: SettingsOptions): Promise<string> {
  const p = raw === "~" || raw.startsWith("~/") ? join(homedir(), raw.slice(1)) : raw;
  if (!isAbsolute(p)) throw invalid(`フォルダは / か ~/ から始まる形で指定してください: ${raw}`);
  let real: string;
  try {
    real = await realpath(resolve(p));
    if (!(await stat(real)).isDirectory()) throw new Error("not a directory");
  } catch {
    throw invalid(`フォルダが見つかりません: ${raw}`);
  }
  const home = await realpath(homedir());
  if (real === "/" || isInside(home, real)) throw invalid(`範囲が広すぎるため、指定できません: ${raw}`);
  if (o.skillsDir && isInside(await realpath(o.skillsDir).catch(() => o.skillsDir!), real)) throw invalid(`karakuri のデータを含むフォルダなので、指定できません: ${raw}`);
  for (const x of [...o.protectedPaths, ...userSecretPaths()]) {
    if (isInside(real, await realpath(x).catch(() => x))) throw invalid(`常に禁止している場所なので、指定できません: ${raw}`);
  }
  return real;
}

export async function parseSettings(raw: Record<string, unknown>, agentId: string, o: SettingsOptions): Promise<CommandSettings> {
  const r = schema.safeParse(raw);
  if (!r.success) throw invalid(r.error.issues.map((i) => `${i.path.join(".") || "settings"}: ${i.message}`).join(" / "));
  const s = r.data;
  const names = s.env.map((e) => e.name);
  if (new Set(names).size !== names.length) throw invalid("同じ名前の環境変数があります");
  for (const e of s.env) if (e.secret && e.value !== undefined) throw invalid(`${e.name} は秘密の項目なので、値は settings に書けません`);

  let { workDir } = s;
  if (!workDir) {
    workDir = join(o.workRoot ?? defaultWorkRoot(), workDirName(agentId));
    await mkdir(workDir, { recursive: true, mode: 0o700 });
  }
  const all = (ps: string[]) => Promise.all(ps.map((p) => folder(p, o)));
  return { ...s, workDir: await folder(workDir, o), readPaths: [...new Set(await all(s.readPaths))], writePaths: [...new Set(await all(s.writePaths))] };
}

/** 保存済みの設定。形は保存するときに確かめてある */
export const asSettings = (v: Record<string, unknown>): CommandSettings => {
  if (typeof v.workDir !== "string") throw invalid("コマンド実行の設定がありません。Bot を保存し直してください");
  return v as CommandSettings;
};
