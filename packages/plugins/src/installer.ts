import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import { invalid, type Logger } from "@karakuri/core";
import type { PluginManifest, PluginOrigin } from "@karakuri/plugin-sdk";
import { MANIFEST_FILE, readManifest, resolveInsideDir } from "./manifest.js";

const execFileAsync = promisify(execFile);

export const ORIGIN_FILE = ".karakuri-origin.json";
export const SDK_PACKAGE = "@karakuri/plugin-sdk";
export const MAX_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1000;
const GIT_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 120_000;

/** 最小限の環境変数（karakuri の .env や秘密を子プロセスに渡さない） */
function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const defaultPath = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", dirname(process.execPath)].filter(Boolean).join(":");
  const env: NodeJS.ProcessEnv = {
    PATH: defaultPath,
    HOME: process.env.HOME,
    USER: process.env.USER,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TMPDIR: process.env.TMPDIR,
    SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
    ...extra,
  };
  return env;
}

// ── ZIP 安全展開（純粋 TS・外部コマンド不要） ────────────────

interface ZipEntry {
  name: string;
  isDir: boolean;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/** ZIP ファイル内のエントリ一覧を読み取り、安全性（Zip Slip・シンボリックリンク・サイズ上限）を検証する */
function parseZipDirectory(buf: Buffer): ZipEntry[] {
  if (buf.length > MAX_ZIP_BYTES) throw invalid(`ZIP ファイルは ${Math.round(MAX_ZIP_BYTES / (1024 * 1024))} MB までです`);
  if (buf.length < 22) throw invalid("ZIP ファイルが壊れています");

  // End of Central Directory (0x06054b50) を末尾から探す
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw invalid("有効な ZIP ファイルではありません");

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (entryCount === 0xffff || cdOffset === 0xffffffff) throw invalid("ZIP64 形式には対応していません");
  if (entryCount > MAX_ZIP_ENTRIES) throw invalid(`ZIP 内のファイル数が上限（${MAX_ZIP_ENTRIES} 件）を超えています`);
  if (cdOffset + cdSize > buf.length) throw invalid("ZIP の構造が不正です");

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw invalid("ZIP のセントラルディレクトリが壊れています");
    }
    const flags = buf.readUInt16LE(pos + 8);
    if ((flags & 1) !== 0) throw invalid("暗号化された ZIP には対応していません");
    const method = buf.readUInt16LE(pos + 10);
    if (method !== 0 && method !== 8) throw invalid(`未対応の圧縮方式（${method}）が含まれています`);

    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    // UNIX 属性でシンボリックリンク（0o120000）が立っていれば拒否
    if (versionMadeBy >> 8 === 3) {
      const mode = (externalAttrs >>> 16) & 0o170000;
      if (mode === 0o120000) throw invalid("シンボリックリンクを含む ZIP は読み込めません");
    }

    const nameStart = pos + 46;
    const rawName = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");
    pos = nameStart + nameLen + extraLen + commentLen;

    if (!rawName || rawName.includes("\0") || rawName.includes("\\")) {
      throw invalid(`不正なファイルパスが ZIP に含まれています: ${rawName}`);
    }
    const isDir = rawName.endsWith("/");
    const clean = rawName.replace(/\/+$/, "");
    if (!clean) continue;

    // macOS の __MACOSX メタデータは無視
    if (clean === "__MACOSX" || clean.startsWith("__MACOSX/")) continue;

    if (clean.startsWith("/")) throw invalid(`絶対パスが ZIP に含まれています: ${rawName}`);
    const segs = clean.split("/");
    if (segs.some((s) => !s || s === "." || s === "..")) {
      throw invalid(`不正なパスが ZIP に含まれています: ${rawName}`);
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNPACKED_BYTES) {
      throw invalid(`展開後の合計サイズが上限（${Math.round(MAX_UNPACKED_BYTES / (1024 * 1024))} MB）を超えています`);
    }

    entries.push({ name: clean, isDir, method, compressedSize, uncompressedSize, localHeaderOffset });
  }

  return entries;
}

/**
 * ZIP を destDir に安全に展開する。
 * GitHub の「Download ZIP」のように全ファイルが単一のトップディレクトリに入っている場合は、その 1 階層を自動で剥がす。
 */
export function extractZipSafe(zipBytes: Uint8Array, destDir: string): void {
  const buf = Buffer.from(zipBytes);
  const entries = parseZipDirectory(buf);
  if (entries.length === 0) throw invalid("ZIP ファイルが空です");

  // 単一トップフォルダ剥がしの判定
  let stripPrefix = "";
  const hasRootManifest = entries.some((e) => !e.isDir && e.name === MANIFEST_FILE);
  if (!hasRootManifest) {
    const tops = new Set(entries.map((e) => e.name.split("/")[0]!));
    if (tops.size === 1) {
      const only = [...tops][0]!;
      if (entries.some((e) => !e.isDir && e.name === `${only}/${MANIFEST_FILE}`)) {
        stripPrefix = `${only}/`;
      }
    }
  }

  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  let writtenBytes = 0;

  for (const e of entries) {
    const rel = stripPrefix ? (e.name === stripPrefix.slice(0, -1) ? "" : e.name.startsWith(stripPrefix) ? e.name.slice(stripPrefix.length) : e.name) : e.name;
    if (!rel) continue;
    const normalized = posix.normalize(rel);
    if (normalized.startsWith("..") || normalized.startsWith("/") || normalized === ".") {
      throw invalid(`不正なパスが ZIP に含まれています: ${e.name}`);
    }
    const outPath = resolveInsideDir(destDir, normalized);

    if (e.isDir) {
      mkdirSync(outPath, { recursive: true, mode: 0o755 });
      continue;
    }

    const lh = e.localHeaderOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
      throw invalid(`ZIP のローカルヘッダが壊れています: ${e.name}`);
    }
    const lhNameLen = buf.readUInt16LE(lh + 26);
    const lhExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + e.compressedSize;
    if (dataEnd > buf.length) throw invalid(`ZIP のデータが途切れています: ${e.name}`);

    const compressed = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    try {
      content = e.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_UNPACKED_BYTES - writtenBytes });
    } catch {
      throw invalid(`ZIP の展開に失敗しました（サイズ上限超過または破損）: ${e.name}`);
    }
    writtenBytes += content.length;
    if (writtenBytes > MAX_UNPACKED_BYTES) {
      throw invalid(`展開後の合計サイズが上限（${Math.round(MAX_UNPACKED_BYTES / (1024 * 1024))} MB）を超えています`);
    }

    mkdirSync(dirname(outPath), { recursive: true, mode: 0o755 });
    writeFileSync(outPath, content, { mode: 0o644 });
  }
}

// ── Git クローン ─────────────────────────────────────────────

const SCP_GIT_RE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?$/;
const GIT_REF_RE = /^[A-Za-z0-9._/-]{1,200}$/;

/** https://・ssh://・git@host:owner/repo のみ許可。file:// や - 始まりは拒否 */
export function validateGitUrl(raw: string): string {
  const url = raw.trim();
  if (!url || url.length > 500) throw invalid("Git リポジトリの URL を入力してください");
  if (url.startsWith("-") || /[\s\0\r\n]/.test(url)) throw invalid("Git URL に使えない文字が含まれています");
  if (SCP_GIT_RE.test(url)) {
    if (url.includes("..")) throw invalid("Git URL に '..' は含められません");
    return url;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid("Git URL は https://・ssh://・git@host:owner/repo の形式で指定してください");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:") {
    throw invalid(`未対応のスキームです（${parsed.protocol}）。https:// または ssh:// / git@... のみ使えます`);
  }
  if (!parsed.hostname) throw invalid("Git URL のホスト名が空です");
  return url;
}

export function validateGitRef(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const ref = raw.trim();
  if (!ref) return undefined;
  if (ref.startsWith("-") || ref.includes("..") || !GIT_REF_RE.test(ref)) {
    throw invalid(`ブランチ・タグ名が不正です: ${ref}`);
  }
  return ref;
}

const GIT_PATH_RE = /^[A-Za-z0-9._/-]{1,200}$/;

/** リポジトリの中のフォルダ（例: plugin、packages/foo）。前後の / と ./ は外す。.. や絶対パスは拒否 */
export function validateGitPath(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const path = raw.trim().replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!path || path === ".") return undefined;
  const bad = () => invalid(`リポジトリ内のフォルダが不正です: ${raw.trim()}`);
  if (path.startsWith("/") || !GIT_PATH_RE.test(path)) throw bad();
  if (path.split("/").some((seg) => !seg || seg === "." || seg === ".." || seg === ".git")) throw bad();
  return path;
}

/** from の中に、from の外を指すシンボリックリンクがあれば拒否する（フォルダだけを取り出すと、外への参照になるため） */
function assertNoEscapingLinks(root: string): void {
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) {
        const target = resolve(dirname(p), readlinkSync(p));
        const rel = relative(root, target);
        if (rel.startsWith("..") || isAbsolute(rel)) throw invalid(`フォルダの外を指すシンボリックリンクがあります: ${relative(root, p)}`);
      } else if (e.isDirectory()) {
        walk(p);
      }
    }
  };
  walk(root);
}

/** クローンしたリポジトリから、指定のフォルダだけを destDir に移す */
function takeSubdir(cloneDir: string, path: string, destDir: string): void {
  let cur = cloneDir;
  for (const seg of path.split("/")) {
    cur = join(cur, seg);
    if (!existsSync(cur)) throw invalid(`リポジトリにフォルダ '${path}' がありません`);
    const st = lstatSync(cur);
    if (st.isSymbolicLink()) throw invalid(`フォルダ '${path}' にシンボリックリンクは使えません`);
    if (!st.isDirectory()) throw invalid(`'${path}' はフォルダではありません`);
  }
  const real = realpathSync(cur);
  const rel = relative(realpathSync(cloneDir), real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw invalid(`リポジトリ内のフォルダが不正です: ${path}`);
  assertNoEscapingLinks(real);
  renameSync(real, destDir);
}

async function cloneGitRepo(gitUrl: string, ref: string | undefined, destDir: string): Promise<{ commit?: string }> {
  const args = [
    "clone",
    "--depth",
    "1",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.file.allow=never",
    ...(ref ? ["--branch", ref] : []),
    "--",
    gitUrl,
    destDir,
  ];
  try {
    await execFileAsync("git", args, {
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      env: minimalEnv({ GIT_TERMINAL_PROMPT: "0" }),
    });
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || String(e)).trim().slice(0, 400);
    throw invalid(`Git リポジトリを取得できませんでした: ${detail}`);
  }

  let commit: string | undefined;
  try {
    const { stdout } = await execFileAsync("git", ["-C", destDir, "rev-parse", "HEAD"], { timeout: 5_000, env: minimalEnv() });
    commit = stdout.trim() || undefined;
  } catch {
    // コミットハッシュ取得失敗は無視
  }
  return { commit };
}

// ── 依存パッケージの安全なインストール ────────────────────────

/** package.json に dependencies がある場合のみ --ignore-scripts 付きでインストールする */
export async function installDependenciesIfNeeded(pluginDir: string, logger: Logger): Promise<void> {
  const pkgPath = join(pluginDir, "package.json");
  if (!existsSync(pkgPath)) return;

  let pkg: { dependencies?: Record<string, unknown> };
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies?: Record<string, unknown> };
  } catch (e) {
    throw invalid(`package.json の JSON が不正です: ${String(e)}`);
  }

  const deps = pkg.dependencies;
  if (!deps || typeof deps !== "object") return;
  // SDK は npm に出していない。karakuri が用意したもの（pluginsDir/node_modules）を使うので、入れない
  if (Object.hasOwn(deps, SDK_PACKAGE)) {
    delete deps[SDK_PACKAGE];
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  }
  if (Object.keys(deps).length === 0) return;

  // ローカルファイル参照（file: / link: / portal: / パス）は適切なフォルダ外参照になるため拒否
  for (const [name, spec] of Object.entries(deps)) {
    const s = String(spec ?? "").trim().toLowerCase();
    if (s.startsWith("file:") || s.startsWith("link:") || s.startsWith("portal:") || s.startsWith("/") || s.startsWith(".")) {
      throw invalid(`依存パッケージ '${name}' にローカルパス参照（${spec}）は使えません`);
    }
  }

  const run = async (cmd: string, args: string[]) => {
    await execFileAsync(cmd, args, {
      cwd: pluginDir,
      timeout: INSTALL_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      env: minimalEnv({ NODE_ENV: "production" }),
    });
  };

  try {
    logger.info("installing plugin dependencies", { dir: pluginDir, count: Object.keys(deps).length });
    try {
      await run("pnpm", ["install", "--prod", "--ignore-scripts"]);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "ENOENT") {
        await run("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"]);
      } else {
        throw e;
      }
    }
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || String(e)).trim().slice(0, 400);
    throw invalid(`プラグインの依存パッケージのインストールに失敗しました: ${detail}`);
  }
}

// ── オリジン読み書き・アトミック配置 ─────────────────────────

export function readOrigin(dir: string): PluginOrigin | undefined {
  const p = join(dir, ORIGIN_FILE);
  if (!existsSync(p)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<PluginOrigin>;
    if ((raw.kind === "zip" || raw.kind === "git") && typeof raw.installedAt === "string") {
      return raw as PluginOrigin;
    }
  } catch {
    // 壊れていても致命的にしない
  }
  return undefined;
}

export function writeOrigin(dir: string, origin: PluginOrigin): void {
  writeFileSync(join(dir, ORIGIN_FILE), JSON.stringify(origin, null, 2) + "\n", { mode: 0o600 });
}

export interface StagedPlugin {
  /** 取得・検証・依存インストールが済んだ一時フォルダ（pluginsDir/.staging-*） */
  stageDir: string;
  manifest: PluginManifest;
  origin: PluginOrigin;
}

export interface StageOptions {
  pluginsDir: string;
  logger: Logger;
  now: () => string;
  /** テスト用：Git クローン処理の差し替え */
  cloneFn?: (gitUrl: string, ref: string | undefined, destDir: string) => Promise<{ commit?: string }>;
  /** テスト用：依存インストール処理の差し替え */
  installDepsFn?: (dir: string, logger: Logger) => Promise<void>;
}

/** 一時フォルダの中身を検証し、依存を入れ、由来を書き込む。失敗したら一時フォルダは消す */
async function finishStage(stageDir: string, origin: PluginOrigin, opts: StageOptions, expectedId?: string): Promise<StagedPlugin> {
  let manifest: PluginManifest;
  try {
    ({ manifest } = readManifest(stageDir));
  } catch (e) {
    throw invalid(e instanceof Error ? e.message : String(e));
  }
  if (expectedId && manifest.id !== expectedId) {
    throw invalid(`更新先のプラグイン ID（${expectedId}）と取得したマニフェストの id（${manifest.id}）が一致しません`);
  }
  const installDeps = opts.installDepsFn ?? installDependenciesIfNeeded;
  await installDeps(stageDir, opts.logger);
  writeOrigin(stageDir, origin);
  chmodSync(stageDir, 0o755);
  return { stageDir, manifest, origin };
}

const newStageDir = (pluginsDir: string) => {
  mkdirSync(pluginsDir, { recursive: true, mode: 0o700 });
  return join(pluginsDir, `.staging-${randomBytes(6).toString("hex")}`);
};

/** ZIP を一時フォルダに展開して検証する。配置はまだしない */
export async function stageZip(zipBytes: Uint8Array, filename: string | undefined, opts: StageOptions): Promise<StagedPlugin> {
  const stageDir = newStageDir(opts.pluginsDir);
  try {
    extractZipSafe(zipBytes, stageDir);
    const origin: PluginOrigin = { kind: "zip", ...(filename ? { filename: filename.slice(0, 200) } : {}), installedAt: opts.now() };
    return await finishStage(stageDir, origin, opts);
  } catch (e) {
    rmSync(stageDir, { recursive: true, force: true });
    throw e;
  }
}

/** Git リポジトリを一時フォルダにクローンして検証する。配置はまだしない */
export async function stageGit(
  rawUrl: string,
  rawRef: string | undefined,
  opts: StageOptions,
  expectedId?: string,
  rawPath?: string,
): Promise<StagedPlugin> {
  const url = validateGitUrl(rawUrl);
  const ref = validateGitRef(rawRef);
  const path = validateGitPath(rawPath);
  const stageDir = newStageDir(opts.pluginsDir);
  // フォルダを指定したときは、リポジトリ全体を別の一時フォルダに取り、そのフォルダだけを移す
  const cloneDir = path ? newStageDir(opts.pluginsDir) : stageDir;
  try {
    const clone = opts.cloneFn ?? cloneGitRepo;
    const { commit } = await clone(url, ref, cloneDir);
    if (path) takeSubdir(cloneDir, path, stageDir);
    const origin: PluginOrigin = { kind: "git", url, ...(ref ? { ref } : {}), ...(path ? { path } : {}), ...(commit ? { commit } : {}), installedAt: opts.now() };
    return await finishStage(stageDir, origin, opts, expectedId);
  } catch (e) {
    rmSync(stageDir, { recursive: true, force: true });
    throw e;
  } finally {
    if (path) rmSync(cloneDir, { recursive: true, force: true });
  }
}

export function discardStage(staged: StagedPlugin): void {
  rmSync(staged.stageDir, { recursive: true, force: true });
}

/**
 * 一時フォルダを pluginsDir/<id> に置く。既にあれば退避して backupDir を返す。
 * 退避したものは、新しい版が動いたら discardBackup、動かなければ restoreBackup で戻す
 */
export function placeStaged(staged: StagedPlugin, pluginsDir: string): { targetDir: string; backupDir?: string } {
  const targetDir = join(pluginsDir, staged.manifest.id);
  let backupDir: string | undefined;
  if (existsSync(targetDir)) {
    backupDir = join(pluginsDir, `.backup-${staged.manifest.id}-${randomBytes(4).toString("hex")}`);
    renameSync(targetDir, backupDir);
  }
  try {
    renameSync(staged.stageDir, targetDir);
  } catch (e) {
    if (backupDir) renameSync(backupDir, targetDir);
    throw e;
  }
  return { targetDir, ...(backupDir ? { backupDir } : {}) };
}

export function restoreBackup(targetDir: string, backupDir: string): void {
  rmSync(targetDir, { recursive: true, force: true });
  renameSync(backupDir, targetDir);
}

export function discardBackup(backupDir: string): void {
  rmSync(backupDir, { recursive: true, force: true });
}
