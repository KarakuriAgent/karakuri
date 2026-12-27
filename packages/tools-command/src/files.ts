// ファイルの道具：読む・書く・一部を直す・探す。karakuri のプロセスで動かし、触れる場所はコマンドと同じ設定で決める
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, matchesGlob, relative, resolve, sep } from "node:path";
import { estimateTokens, invalid, type AgentToolContext, type ToolContext, type ToolDefinition, type ToolResult } from "@karakuri/core";
import { isSecretName } from "./catalog.js";
import { SecretMasker, type Secret } from "./output.js";
import { unchanged } from "./runner.js";
import { isInside, userSecretPaths, type CommandSettings, SHARED_NOTE } from "./settings.js";
import { MAX_WALK_ENTRIES, SKIPPED_DIRS, walk, type WalkOptions } from "./walk.js";

const MAX_READ_BYTES = 10 * 1024 * 1024;
/** モデルに見せる画像の上限。base64 にすると約 5 MB で、これを超えると断る API がある */
const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;
const MAX_WRITE_CHARS = 5_000_000;
const DEFAULT_LINES = 2_000;
const MAX_LINE_CHARS = 2_000;
const MAX_FOUND = 500;
const MAX_MATCHES = 200;
const MATCH_LINE_CHARS = 300;
/** 中を探すファイルの大きさの上限 */
const MAX_SEARCH_BYTES = 2 * 1024 * 1024;
const DEFAULT_RESULT_TOKENS = 8_000;

const PATH = { type: "string", description: "ファイルのパス。作業フォルダからの相対か、絶対パス" };

export const READ_FILE: ToolDefinition = {
  name: "read_file",
  label: "ファイルを読む",
  defaultAction: "allow",
  description: "テキストのファイルを読む。各行の頭に行番号とタブを付けて返す（行番号は中身ではない）。長いファイルは offset と limit で区切って読む。画像（PNG・JPEG・WebP・GIF）は画像として見え、ほかの道具に渡せる ID が付く。",
  inputSchema: {
    type: "object",
    properties: {
      path: PATH,
      offset: { type: "integer", minimum: 1, description: "読み始める行。省略時は 1" },
      limit: { type: "integer", minimum: 1, description: `読む行数。省略時は ${DEFAULT_LINES}` },
    },
    required: ["path"],
  },
};

export const WRITE_FILE: ToolDefinition = {
  name: "write_file",
  label: "ファイルを書く",
  defaultAction: "auto",
  description: "ファイルを新しく作るか、中身を丸ごと置き換える。フォルダがなければ作る。一部だけ直すときは edit_file を使う。会話にある画像などを保存するときは、content の代わりに file_id を渡す。",
  inputSchema: { type: "object", properties: { path: PATH, content: { type: "string", description: "書く中身の全体" }, file_id: { type: "string", description: "保存する会話のファイルの ID。送られた画像は <attachment> の id、道具のファイルは結果に書かれた ID" } }, required: ["path"] },
};

export const EDIT_FILE: ToolDefinition = {
  name: "edit_file",
  label: "ファイルの一部を直す",
  defaultAction: "auto",
  description: "ファイルの中の old_text を new_text に置き換える。old_text は、空白や改行も含めて中身のとおりに書く（read_file の行番号は入れない）。1 か所だけに当てはまるよう、前後も含めて書く。",
  inputSchema: {
    type: "object",
    properties: {
      path: PATH,
      old_text: { type: "string", description: "置き換える部分" },
      new_text: { type: "string", description: "置き換えた後の部分。空なら消す" },
      replace_all: { type: "boolean", description: "true なら、当てはまるところをすべて置き換える" },
    },
    required: ["path", "old_text", "new_text"],
  },
};

export const FIND_FILES: ToolDefinition = {
  name: "find_files",
  label: "ファイルを名前で探す",
  defaultAction: "allow",
  description: `ファイルとフォルダを名前で探し、パスを返す。フォルダには末尾に / を付ける。${SKIPPED_DIRS.join(" と ")} の中は、path で直接指さない限り探さない。`,
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "名前の形（glob）。例: *.md、src/**/*.ts。/ がなければ名前だけと比べる。省略するとすべて" },
      path: { type: "string", description: "探すフォルダ。省略時は作業フォルダ" },
    },
  },
};

export const SEARCH_FILES: ToolDefinition = {
  name: "search_files",
  label: "ファイルの中を探す",
  defaultAction: "allow",
  description: `テキストのファイルの中から、文字列を含む行を探し、パス・行番号・その行を返す。正規表現は使えない。${SKIPPED_DIRS.join(" と ")} の中は、path で直接指さない限り探さない。`,
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "探す文字列" },
      path: { type: "string", description: "探すフォルダかファイル。省略時は作業フォルダ" },
      glob: { type: "string", description: "探すファイルの名前の形。例: *.ts" },
      ignore_case: { type: "boolean", description: "true なら大文字と小文字を区別しない" },
    },
    required: ["query"],
  },
};

export const FILE_TOOLS = [READ_FILE, WRITE_FILE, EDIT_FILE, FIND_FILES, SEARCH_FILES];

export interface FileToolsOptions {
  protectedPaths: string[];
}

type Ctx = ToolContext & AgentToolContext;

/** その Bot が触れる場所。どれもリンクをたどった先 */
interface Area {
  workDir: string;
  read: string[];
  write: string[];
  /** 常に禁止の場所。スキルのフォルダは、その中にあっても読める */
  denied(path: string): boolean;
}

async function areaOf(s: CommandSettings, ctx: Ctx, o: FileToolsOptions): Promise<Area> {
  const write = await unchanged([s.workDir, ...s.writePaths]);
  const skills = await Promise.all((ctx.skills?.readPaths ?? []).map((p) => realpath(p).catch(() => p)));
  const read = [...write, ...(await unchanged(s.readPaths)), ...skills];
  const deny = [...new Set((await Promise.all([...o.protectedPaths, ...userSecretPaths()].map(async (p) => [p, await realpath(p).catch(() => p)]))).flat())];
  return { workDir: s.workDir, read, write, denied: (p) => deny.some((d) => isInside(p, d)) && !skills.some((k) => isInside(p, k)) };
}

const str = (v: unknown, name: string, required = true): string | undefined => {
  if (v === undefined || v === null || (v === "" && !required)) {
    if (required) throw invalid(`${name} を指定してください`);
    return undefined;
  }
  if (typeof v !== "string") throw invalid(`${name} は文字で指定してください`);
  if (v.includes("\0")) throw invalid(`${name} に使えない文字が入っています`);
  return v;
};

const int = (v: unknown, name: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw invalid(`${name} は 1 以上の整数で指定してください`);
  return n;
};

/** 画面とモデルに見せる形。作業フォルダの中なら相対にする */
const shown = (a: Area, p: string) => (isInside(p, a.workDir) && p !== a.workDir ? relative(a.workDir, p) : p);

/** 一番近い、今あるところまでリンクをたどり、残りを足す */
async function realish(p: string): Promise<string> {
  const rest: string[] = [];
  for (let at = p; ; ) {
    try {
      return join(await realpath(at), ...rest.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const up = dirname(at);
      if (up === at) throw e;
      rest.push(basename(at));
      at = up;
    }
  }
}

/** 根からの各部分に、秘密の名前がないか */
const secretPart = (root: string, p: string) => relative(root, p).split(sep).some((n) => n && isSecretName(n));

/**
 * 使ってよいパスか確かめ、リンクをたどった先を返す。
 * 確かめた後にリンクへ置き換えられると外を指せるので、最後の部分はリンクを開かない（O_NOFOLLOW）。途中のフォルダの置き換えまでは防げない
 */
async function place(a: Area, raw: string, write: boolean): Promise<string> {
  const asked = resolve(a.workDir, raw);
  let real: string;
  try {
    real = await realish(asked);
  } catch {
    throw invalid(`見つかりません: ${raw}`);
  }
  const roots = write ? a.write : a.read;
  const root = roots.filter((r) => isInside(real, r)).sort((x, y) => y.length - x.length)[0];
  if (!root || a.denied(real)) {
    const readOnly = write && a.read.some((r) => isInside(real, r));
    throw invalid(readOnly ? `読むだけのフォルダなので、書けません: ${raw}` : `使えるフォルダの外なので、触れません: ${raw}`);
  }
  if (isSecretName(basename(asked)) || secretPart(root, real))
    throw invalid(`秘密が入っていそうなファイル（.env や鍵など）なので、読むことも書くこともできません: ${raw}。中身が要るときは、ユーザーに頼んでください`);
  return real;
}

async function maskerOf(s: CommandSettings, ctx: Ctx): Promise<SecretMasker> {
  const secrets: Secret[] = [];
  for (const e of s.env) {
    if (!e.secret) continue;
    const value = await ctx.agentSecret(e.name);
    if (value !== undefined) secrets.push({ name: e.name, value });
  }
  return new SecretMasker(secrets);
}

const mask = (m: SecretMasker, text: string) => m.push(text) + m.flush();

const looksBinary = (b: Buffer) => b.subarray(0, 8000).includes(0);

/** 中身から画像の種類を決める。画像でなければ undefined */
function imageTypeOf(b: Buffer): string | undefined {
  if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (b.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (/^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return "image/gif";
  return undefined;
}

async function readBytes(p: string, raw: string, maxBytes: number): Promise<Buffer> {
  const st = await lstat(p).catch(() => undefined);
  if (!st) throw invalid(`見つかりません: ${raw}`);
  if (st.isDirectory()) throw invalid(`フォルダです。中を見るときは find_files を使ってください: ${raw}`);
  if (!st.isFile()) throw invalid(`普通のファイルではありません: ${raw}`);
  if (st.size > maxBytes) throw invalid(`大きすぎます（${st.size.toLocaleString("en-US")} バイト）: ${raw}`);
  const f = await open(p, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await f.readFile();
  } finally {
    await f.close();
  }
}

function textOf(data: Buffer, raw: string): string {
  if (looksBinary(data)) throw invalid(`テキストのファイルではありません: ${raw}`);
  return data.toString("utf8");
}

async function writeWhole(p: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(p), { recursive: true });
  const f = await open(p, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o644);
  try {
    await f.writeFile(content);
  } finally {
    await f.close();
  }
}

const count = (text: string, part: string) => {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) n++;
  return n;
};

/** 先頭から、見積もりが maxTokens に収まる行 */
function fitLines(lines: string[], maxTokens: number): number {
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    used += estimateTokens(lines[i]!) + 1;
    if (used > maxTokens) return Math.max(1, i);
  }
  return lines.length;
}

/** 名前の形と比べる。/ がなければ名前だけと比べる */
const globMatch = (rel: string, name: string, pattern: string) => (pattern.includes("/") ? matchesGlob(rel, pattern) : matchesGlob(name, pattern));

async function readFileTool(a: Area, args: Record<string, unknown>, ctx: Ctx, m: SecretMasker): Promise<string | ToolResult> {
  const raw = str(args.path, "path")!;
  const offset = int(args.offset, "offset") ?? 1;
  const limit = int(args.limit, "limit") ?? DEFAULT_LINES;
  const p = await place(a, raw, false);
  const data = await readBytes(p, raw, MAX_READ_BYTES);
  const mimeType = imageTypeOf(data);
  if (mimeType) {
    if (data.byteLength > MAX_IMAGE_BYTES) throw invalid(`画像が大きすぎます（${data.byteLength.toLocaleString("en-US")} バイト。${MAX_IMAGE_BYTES.toLocaleString("en-US")} バイトまで）: ${raw}`);
    return { content: [{ type: "text", text: `[${shown(a, p)}：画像です]` }, { type: "image", mimeType, data: data.toString("base64") }] };
  }
  const text = textOf(data, raw);
  const all = text.split("\n");
  if (all.length > 1 && all.at(-1) === "") all.pop();
  if (!text) return `[${shown(a, p)}：空のファイルです]`;
  if (offset > all.length) throw invalid(`offset が行数（${all.length} 行）を超えています`);
  const width = String(Math.min(all.length, offset + limit - 1)).length;
  const lines = all.slice(offset - 1, offset - 1 + limit).map((l, i) => `${String(offset + i).padStart(width)}\t${l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…［この行は長いので省きました］` : l}`);
  const n = fitLines(lines, Math.max(200, (ctx.maxResultTokens ?? DEFAULT_RESULT_TOKENS) - 200));
  const end = offset + n - 1;
  const more = end < all.length ? `。続きは offset=${end + 1} で読めます` : "";
  return `${mask(m, lines.slice(0, n).join("\n"))}\n[${shown(a, p)}：${all.length} 行のうち ${offset}〜${end} 行目${more}]`;
}

async function writeFileTool(a: Area, args: Record<string, unknown>, ctx: Ctx): Promise<string> {
  const raw = str(args.path, "path")!;
  const fileId = str(args.file_id, "file_id", false);
  if (fileId && args.content) throw invalid("content と file_id は、どちらか 1 つだけを指定してください");
  if (!fileId && typeof args.content !== "string") throw invalid("content か file_id を指定してください");
  const file = fileId ? await ctx.file?.(fileId) : undefined;
  if (fileId && !file) throw invalid(`ファイル '${fileId}' が見つかりません。この会話にあるファイルの ID だけを使えます`);
  const content = str(args.content, "content", false) ?? "";
  if (content.length > MAX_WRITE_CHARS) throw invalid(`content は ${MAX_WRITE_CHARS.toLocaleString("en-US")} 文字までにしてください`);
  const p = await place(a, raw, true);
  const before = await stat(p).catch(() => undefined);
  if (before?.isDirectory()) throw invalid(`フォルダです: ${raw}`);
  await writeWhole(p, file ? file.data : content);
  if (file) return `${before ? "置き換えました" : "作りました"}: ${shown(a, p)}（${file.mimeType}、${file.data.byteLength.toLocaleString("en-US")} バイト）`;
  return `${before ? "置き換えました" : "作りました"}: ${shown(a, p)}（${content ? content.split("\n").length : 0} 行）`;
}

async function editFileTool(a: Area, args: Record<string, unknown>): Promise<string> {
  const raw = str(args.path, "path")!;
  const oldText = str(args.old_text, "old_text")!;
  const newText = str(args.new_text, "new_text", false) ?? "";
  if (!oldText) throw invalid("old_text が空です。ファイルを丸ごと書くときは write_file を使ってください");
  if (oldText === newText) throw invalid("old_text と new_text が同じです");
  const p = await place(a, raw, true);
  const text = textOf(await readBytes(p, raw, MAX_READ_BYTES), raw);
  const n = count(text, oldText);
  if (!n) throw invalid(`old_text が見つかりません: ${raw}。空白や改行も含めて、中身のとおりに書いてください。read_file で読み直すと確かめられます`);
  if (n > 1 && args.replace_all !== true) throw invalid(`old_text が ${n} か所に当てはまります。前後も含めて 1 か所に絞るか、すべて置き換えるなら replace_all を true にしてください`);
  const next = text.split(oldText).join(newText);
  if (next.length > MAX_WRITE_CHARS) throw invalid(`直した後の中身が ${MAX_WRITE_CHARS.toLocaleString("en-US")} 文字を超えます`);
  await writeWhole(p, next);
  return `直しました: ${shown(a, p)}（${n} か所）`;
}

/** 探すところ。ファイルを指したら、そのファイルだけ */
async function startOf(a: Area, raw: string | undefined): Promise<{ root: string; file: boolean }> {
  const root = await place(a, raw || ".", false);
  const st = await lstat(root).catch(() => undefined);
  if (!st) throw invalid(`見つかりません: ${raw}`);
  return { root, file: !st.isDirectory() };
}

const walkOptions = (a: Area, ctx: Ctx): WalkOptions => ({ denied: a.denied, signal: ctx.signal, budget: { left: MAX_WALK_ENTRIES } });
const cutShort = (o: WalkOptions) => (o.budget.exhausted ? `\n[数が多いので、${MAX_WALK_ENTRIES.toLocaleString("en-US")} 件を見たところで止めました。path か pattern で絞ってください]` : "");

async function findFilesTool(a: Area, args: Record<string, unknown>, ctx: Ctx): Promise<string> {
  const pattern = str(args.pattern, "pattern", false);
  const { root, file } = await startOf(a, str(args.path, "path", false));
  if (file) throw invalid("path にはフォルダを指定してください");
  const o = walkOptions(a, ctx);
  const found: string[] = [];
  let more = false;
  for await (const e of walk(root, o)) {
    if (pattern && !globMatch(relative(root, e.path), basename(e.path), pattern)) continue;
    if (found.length >= MAX_FOUND) {
      more = true;
      break;
    }
    found.push(shown(a, e.path) + (e.dir ? "/" : ""));
  }
  if (!found.length) return `見つかりませんでした${cutShort(o)}`;
  return `${found.join("\n")}${more ? `\n[${MAX_FOUND} 件を超えたので、ここまでにしました。path か pattern で絞ってください]` : ""}${cutShort(o)}`;
}

async function searchFilesTool(a: Area, args: Record<string, unknown>, ctx: Ctx, m: SecretMasker): Promise<string> {
  const query = str(args.query, "query")!;
  if (!query.trim()) throw invalid("query が空です");
  const glob = str(args.glob, "glob", false);
  const fold = args.ignore_case === true;
  const needle = fold ? query.toLowerCase() : query;
  const { root, file } = await startOf(a, str(args.path, "path", false));
  const o = walkOptions(a, ctx);
  const files = file ? [{ path: root, dir: false }] : walk(root, o);
  const out: string[] = [];
  const maxTokens = Math.max(200, (ctx.maxResultTokens ?? DEFAULT_RESULT_TOKENS) - 200);
  let used = 0;
  let more = false;
  search: for await (const e of files) {
    if (e.dir) continue;
    if (glob && !globMatch(relative(root, e.path), basename(e.path), glob)) continue;
    let text: string;
    try {
      const st = await lstat(e.path);
      if (!st.isFile() || st.size > MAX_SEARCH_BYTES) continue;
      const buf = await readFile(e.path);
      if (looksBinary(buf)) continue;
      text = buf.toString("utf8");
    } catch {
      continue;
    }
    if (!(fold ? text.toLowerCase() : text).includes(needle)) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!(fold ? line.toLowerCase() : line).includes(needle)) continue;
      const row = `${shown(a, e.path)}:${i + 1}: ${line.length > MATCH_LINE_CHARS ? `${line.slice(0, MATCH_LINE_CHARS)}…` : line}`;
      used += estimateTokens(row) + 1;
      if (out.length >= MAX_MATCHES || used > maxTokens) {
        more = true;
        break search;
      }
      out.push(row);
    }
  }
  if (!out.length) return `見つかりませんでした${cutShort(o)}`;
  return `${mask(m, out.join("\n"))}${more ? "\n[多いので、ここまでにしました。path か glob で絞ってください]" : ""}${cutShort(o)}`;
}

export async function executeFileTool(tool: string, raw: unknown, s: CommandSettings, ctx: Ctx, o: FileToolsOptions): Promise<string | ToolResult> {
  const args = (raw ?? {}) as Record<string, unknown>;
  const a = await areaOf(s, ctx, o);
  switch (tool) {
    case READ_FILE.name:
      return readFileTool(a, args, ctx, await maskerOf(s, ctx));
    case WRITE_FILE.name:
      return writeFileTool(a, args, ctx);
    case EDIT_FILE.name:
      return editFileTool(a, args);
    case FIND_FILES.name:
      return findFilesTool(a, args, ctx);
    case SEARCH_FILES.name:
      return searchFilesTool(a, args, ctx, await maskerOf(s, ctx));
    default:
      throw invalid(`'${tool}' という道具はありません`);
  }
}

/** ファイルの道具の説明に足す、使えるフォルダ */
export function describeFolders(s: CommandSettings): string {
  return [
    `- 作業フォルダ（読み書きできる）: ${s.workDir}`,
    ...(s.writePaths.length ? [`- ほかに読み書きできるフォルダ: ${s.writePaths.join("、")}`] : []),
    ...(s.readPaths.length ? [`- 読むだけのフォルダ: ${s.readPaths.join("、")}`] : []),
    SHARED_NOTE,
    "- .env や鍵など、秘密が入っていそうなファイルは読み書きできない",
  ].join("\n");
}
