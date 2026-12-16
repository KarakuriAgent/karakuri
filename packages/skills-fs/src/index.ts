// スキルをフォルダに置く。正はファイルなので、何も覚えずに毎回読む
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { conflict, invalid, KarakuriError, notFound, splitSkill, type SkillEntry, type SkillFile, type SkillOrigin, type SkillStore } from "@karakuri/core";
import { parse } from "yaml";

const MAIN = "SKILL.md";
/** 取り込み元。. で始まるので、一覧にも Bot にも出ない */
const ORIGIN = ".karakuri-origin.json";
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NAME_HINT = "スキルの名前は、英小文字・数字・- の 64 文字までにしてください";
const MAX_DESCRIPTION = 1_024;
/** 分類のフォルダも含めた深さ */
const MAX_DEPTH = 3;
const MAX_FILE_BYTES = 1_000_000;
const MAX_TOTAL_BYTES = 20_000_000;
const MAX_FILES = 1_000;

/** 取り込まず、一覧にも出さないもの（.git、.DS_Store、.venv など） */
const ignored = (name: string) => name.startsWith(".") || name === "node_modules" || name === "__pycache__";
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

function parsePath(file: string): string[] {
  const parts = file.split("/");
  if (file.length > 500 || parts.length > 10 || parts.some((p) => !p || p === "." || p === ".." || p.length > 200 || /[\\\u0000-\u001f]/.test(p))) throw invalid(`ファイルの場所は、スキルのフォルダからの相対で指定してください: ${file}`);
  if (parts.some(ignored)) throw invalid(`. で始まる名前、node_modules、__pycache__ は使えません: ${file}`);
  // macOS のファイル名は、大文字と小文字を区別しない
  if (parts.length === 1 && parts[0] !== MAIN && parts[0]!.toLowerCase() === MAIN.toLowerCase()) throw invalid(`${MAIN} は、この大文字と小文字で書いてください: ${file}`);
  return parts;
}

/** SKILL.md の説明。正しくなければ投げる */
function parseDescription(content: string): string {
  const { head } = splitSkill(content);
  if (head === undefined) throw invalid(`${MAIN} の先頭に、--- で囲んだ説明がありません`);
  let meta: unknown;
  try {
    meta = parse(head);
  } catch (e) {
    throw invalid(`${MAIN} の先頭の YAML を読めません: ${(e as Error).message.split("\n")[0]}`);
  }
  const d = (meta as { description?: unknown } | null)?.description;
  if (typeof d !== "string" || !d.trim()) throw invalid(`${MAIN} の先頭に description がありません`);
  const description = d.replace(/\s+/g, " ").trim();
  if (description.length > MAX_DESCRIPTION) throw invalid(`description は ${MAX_DESCRIPTION} 文字までにしてください`);
  return description;
}

function decode(data: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw invalid(`${MAIN} は UTF-8 の文字で書いてください`);
  }
}

function checkSize(files: { path: string; size: number }[]): void {
  for (const f of files) if (f.size > MAX_FILE_BYTES) throw invalid(`1 ファイルは 1 MB までです: ${f.path}`);
  if (files.length > MAX_FILES) throw invalid(`1 つのスキルに置けるのは ${MAX_FILES} ファイルまでです`);
  if (files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL_BYTES) throw invalid("1 つのスキルの大きさは、合計 20 MB までです");
}

export class FsSkillStore implements SkillStore {
  constructor(readonly root: string) {}

  async list(): Promise<SkillEntry[]> {
    const root = await realpath(this.root).catch(() => undefined);
    if (!root) return [];
    const found: SkillEntry[] = [];
    await this.scan(root, 1, found);
    const count = new Map<string, number>();
    for (const s of found) count.set(s.name, (count.get(s.name) ?? 0) + 1);
    return found
      .map((s) => (count.get(s.name)! > 1 ? { ...s, error: "同じ名前のスキルが 2 つ以上あります。置き場所で、フォルダの名前を変えてください" } : s))
      .sort((a, b) => (a.name === b.name ? (a.dir < b.dir ? -1 : 1) : a.name < b.name ? -1 : 1));
  }

  private async scan(dir: string, depth: number, out: SkillEntry[]): Promise<void> {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      // リンクは isDirectory にならない。囲いに渡す場所が、置き場所の外に広がらないように
      if (!e.isDirectory() || ignored(e.name)) continue;
      const path = join(dir, e.name);
      const main = await lstat(join(path, MAIN)).catch(() => undefined);
      if (!main) {
        if (depth < MAX_DEPTH) await this.scan(path, depth + 1, out);
        continue;
      }
      const entry: SkillEntry = { name: e.name, description: "", dir: path };
      try {
        if (!NAME.test(e.name)) throw invalid(NAME_HINT);
        entry.description = parseDescription(decode(await this.read(path, MAIN)));
      } catch (x) {
        entry.error = (x as Error).message;
      }
      const origin = await this.origin(path);
      if (origin) entry.origin = origin;
      out.push(entry);
    }
  }

  private async origin(dir: string): Promise<SkillOrigin | undefined> {
    const path = join(dir, ORIGIN);
    if (!(await lstat(path).catch(() => undefined))?.isFile()) return undefined;
    try {
      const o = JSON.parse(await readFile(path, "utf8")) as SkillOrigin;
      return typeof o.providerId === "string" && typeof o.name === "string" && typeof o.uri === "string" && Array.isArray(o.files) ? o : undefined;
    } catch {
      return undefined;
    }
  }

  async files(dir: string): Promise<SkillFile[]> {
    const out: SkillFile[] = [];
    const walk = async (d: string): Promise<void> => {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        if (ignored(e.name) || out.length > MAX_FILES) continue;
        const path = join(d, e.name);
        if (e.isDirectory()) await walk(path);
        else if (e.isFile()) out.push({ path: relative(dir, path).split(sep).join("/"), size: (await stat(path)).size });
      }
    };
    await walk(dir);
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async read(dir: string, file: string): Promise<Uint8Array> {
    const path = await this.resolve(dir, file);
    const s = await lstat(path).catch(() => undefined);
    if (!s?.isFile()) throw notFound("file", file);
    if (s.size > MAX_FILE_BYTES) throw invalid(`1 MB を超えるファイルは読めません: ${file}`);
    return readFile(path);
  }

  async add(name: string, files: { path: string; data: Uint8Array }[], origin?: SkillOrigin): Promise<string[]> {
    if (!NAME.test(name)) throw invalid(NAME_HINT);
    const dir = join(this.root, name);
    return this.build(files, origin, async (temp) => {
      if (await lstat(dir).catch(() => undefined)) throw conflict(`'${name}' という名前のフォルダは既にあります`);
      await rename(temp, dir);
    });
  }

  async replace(dir: string, files: { path: string; data: Uint8Array }[], origin: SkillOrigin): Promise<string[]> {
    return this.build(files, origin, async (temp) => {
      const old = join(this.root, `.deleted-${randomUUID()}`);
      await rename(dir, old);
      try {
        await rename(temp, dir);
      } catch (e) {
        await rename(old, dir);
        throw e;
      }
      await rm(old, { recursive: true, force: true });
    });
  }

  /** 一時フォルダにそろえてから、place で本当の場所に移す */
  private async build(files: { path: string; data: Uint8Array }[], origin: SkillOrigin | undefined, place: (temp: string) => Promise<void>): Promise<string[]> {
    const skipped = files.filter((f) => f.path.split("/").some((p) => p !== "." && p !== ".." && ignored(p))).map((f) => f.path);
    const kept = files.filter((f) => !skipped.includes(f.path));
    checkSize(kept.map((f) => ({ path: f.path, size: f.data.length })));
    const main = kept.find((f) => f.path === MAIN);
    if (!main) throw invalid(`フォルダのすぐ下に ${MAIN} がありません`);
    parseDescription(decode(main.data));
    const paths = kept.map((f) => parsePath(f.path));

    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = join(this.root, `.new-${randomUUID()}`);
    try {
      for (const [i, parts] of paths.entries()) {
        const path = join(temp, ...parts);
        await mkdir(dirname(path), { recursive: true });
        await this.put(path, kept[i]!.data, "wx");
      }
      if (origin) await writeFile(join(temp, ORIGIN), JSON.stringify(origin), { flag: "wx", mode: 0o600 });
      await place(temp);
    } catch (e) {
      await rm(temp, { recursive: true, force: true });
      throw this.explain(e);
    }
    return skipped;
  }

  async write(dir: string, file: string, data: Uint8Array): Promise<void> {
    const path = await this.resolve(dir, file);
    if (file === MAIN) parseDescription(decode(data));
    checkSize([...(await this.files(dir)).filter((f) => f.path !== file), { path: file, size: data.length }]);
    const cur = await lstat(path).catch(() => undefined);
    if (cur && !cur.isFile()) throw invalid(`同じ名前のフォルダがあります: ${file}`);
    const temp = join(dir, `.new-${randomUUID()}`);
    try {
      await mkdir(dirname(path), { recursive: true });
      await this.put(temp, data, "wx");
      await rename(temp, path);
    } catch (e) {
      await rm(temp, { force: true });
      throw this.explain(e);
    }
  }

  async deleteFile(dir: string, file: string): Promise<void> {
    const path = await this.resolve(dir, file);
    if (file === MAIN) throw invalid(`${MAIN} は削除できません。スキルごと削除してください`);
    if (!(await lstat(path).catch(() => undefined))?.isFile()) throw notFound("file", file);
    await rm(path);
    // 空になったフォルダも片付ける
    for (let d = dirname(path); d !== dir; d = dirname(d)) if (!(await rmdir(d).then(() => true, () => false))) break;
  }

  async delete(dir: string): Promise<void> {
    // 途中で失敗しても、半分だけ残ったスキルが見えないように
    const gone = join(this.root, `.deleted-${randomUUID()}`);
    await rename(dir, gone);
    await rm(gone, { recursive: true, force: true });
  }

  async venv(): Promise<string | undefined> {
    const root = await realpath(this.root).catch(() => undefined);
    const dir = root && join(root, ".venv");
    return dir && (await lstat(dir).catch(() => undefined))?.isDirectory() && (await stat(join(dir, "bin")).catch(() => undefined)) ? dir : undefined;
  }

  /** 途中にリンクがあれば断る */
  private async resolve(dir: string, file: string): Promise<string> {
    const parts = parsePath(file);
    let path = dir;
    for (const p of parts) {
      path = join(path, p);
      if ((await lstat(path).catch(() => undefined))?.isSymbolicLink()) throw invalid(`リンクは使えません: ${file}`);
    }
    return path;
  }

  /** #! で始まるものは、そのまま動かせるようにする（ブラウザから送ると、実行の権限が消える） */
  private put(path: string, data: Uint8Array, flag: "wx"): Promise<void> {
    return writeFile(path, data, { flag, mode: data[0] === 0x23 && data[1] === 0x21 ? 0o755 : 0o644 });
  }

  private explain(e: unknown): unknown {
    if (e instanceof KarakuriError) return e;
    if (["EEXIST", "ENOTEMPTY"].includes(code(e) ?? "")) return conflict("同じ名前のファイルかフォルダがあります（大文字と小文字は区別されません）");
    if (["ENOTDIR", "EISDIR", "ENAMETOOLONG"].includes(code(e) ?? "")) return invalid("ファイルとフォルダの名前が重なっているか、長すぎます");
    return e;
  }
}
