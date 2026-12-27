// 画面のファイラー：Bot の作業フォルダの中を見て、読み書きする。触れるのは作業フォルダの中だけ（秘密のファイルも見せる。使うのは本人だけのため）
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { conflict, invalid, KarakuriError } from "@karakuri/core";
import { isInside } from "./settings.js";

/** 画面で読む・送るファイルの大きさの上限 */
export const MAX_WORKSPACE_FILE_BYTES = 50 * 1024 * 1024;
/** 1 つのフォルダで返す数の上限 */
const MAX_ENTRIES = 5_000;

export interface WorkspaceEntry {
  name: string;
  kind: "dir" | "file" | "link" | "other";
  size: number;
  modifiedAt: string;
}

export interface WorkspaceListing {
  /** 作業フォルダの絶対パス */
  root: string;
  /** 作業フォルダからの相対パス。根は "" */
  path: string;
  entries: WorkspaceEntry[];
  /** 多すぎて、一部だけを返した */
  truncated?: true;
}

export interface WorkspaceFile {
  data: Uint8Array;
  /** 中身から作る。保存のときに、開いた後でほかが変えていないかを確かめる */
  revision: string;
  mimeType: string;
  /** 文字のファイル（UTF-8 で読めて、NUL がない） */
  text: boolean;
}

const missing = (raw: string) => new KarakuriError("not_found", `見つかりません: ${raw || "/"}`);
export const revisionOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 16);

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

function isText(data: Uint8Array): boolean {
  if (data.subarray(0, 8000).includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

const kindOf = (st: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): WorkspaceEntry["kind"] =>
  st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";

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

/** Bot の作業フォルダ 1 つ分 */
export class Workspace {
  /** label は、断るときの文に出す呼び名 */
  constructor(
    private readonly dir: string,
    private readonly label = "作業フォルダ",
  ) {}

  private async root(): Promise<string> {
    try {
      return await realpath(this.dir);
    } catch {
      throw new KarakuriError("not_found", `${this.label}が見つかりません: ${this.dir}`);
    }
  }

  /**
   * 相対パスを、作業フォルダの中の絶対パスにする。
   * follow なら、リンクをたどった先も中にあるかを確かめる（読む・書く）。しないときは、リンクそのものを扱う（消す・名前を変える）
   */
  private async place(raw: string, follow: boolean): Promise<{ root: string; path: string }> {
    if (raw.includes("\0")) throw invalid("パスに使えない文字が入っています");
    const root = await this.root();
    const path = resolve(root, raw.replace(/^\/+/, ""));
    if (!isInside(path, root)) throw invalid(`${this.label}の外なので、触れません: ${raw}`);
    if (path === root) return { root, path };
    const real = await realish(follow ? path : dirname(path)).catch(() => path);
    if (!isInside(real, root)) throw invalid(`${this.label}の外を指しているので、触れません: ${raw}`);
    return { root, path };
  }

  private shown = (root: string, p: string) => relative(root, p).split(sep).join("/");

  async list(raw = ""): Promise<WorkspaceListing> {
    const { root, path } = await this.place(raw, true);
    const st = await lstat(path).catch(() => undefined);
    if (!st) throw missing(raw);
    let names: string[];
    try {
      names = await readdir(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOTDIR") throw invalid(`フォルダではありません: ${raw}`);
      throw e;
    }
    const truncated = names.length > MAX_ENTRIES;
    const entries = (
      await Promise.all(
        names.slice(0, MAX_ENTRIES).map(async (name): Promise<WorkspaceEntry | undefined> => {
          const s = await lstat(join(path, name)).catch(() => undefined);
          return s && { name, kind: kindOf(s), size: s.isFile() ? s.size : 0, modifiedAt: s.mtime.toISOString() };
        }),
      )
    )
      .filter((e): e is WorkspaceEntry => !!e)
      .sort((a, b) => (a.kind === "dir") !== (b.kind === "dir") ? (a.kind === "dir" ? -1 : 1) : a.name.localeCompare(b.name, "ja"));
    return { root, path: this.shown(root, path), entries, ...(truncated ? { truncated: true as const } : {}) };
  }

  async read(raw: string): Promise<WorkspaceFile> {
    const { path } = await this.place(raw, true);
    const st = await lstat(path).catch(() => undefined);
    if (!st) throw missing(raw);
    // リンクは、たどった先が中にあると確かめてある
    const target = st.isSymbolicLink() ? await lstat(await realpath(path)) : st;
    if (target.isDirectory()) throw invalid(`フォルダです: ${raw}`);
    if (!target.isFile()) throw invalid(`ふつうのファイルではありません: ${raw}`);
    if (target.size > MAX_WORKSPACE_FILE_BYTES) throw invalid(`大きすぎるので開けません（${MAX_WORKSPACE_FILE_BYTES / 1024 / 1024} MB まで）: ${raw}`);
    const data = new Uint8Array(await readFile(path));
    const image = IMAGE_TYPES[extname(path).toLowerCase()];
    const text = !image && isText(data);
    return { data, revision: revisionOf(data), mimeType: image ?? (text ? "text/plain; charset=utf-8" : "application/octet-stream"), text };
  }

  /**
   * 書く。親のフォルダがなければ作る。
   * revision を渡すと、今の中身と違えば上書きしない。create なら、すでにあるときに上書きしない
   */
  async write(raw: string, data: Uint8Array, o: { revision?: string; create?: boolean } = {}): Promise<{ path: string; revision: string }> {
    if (data.byteLength > MAX_WORKSPACE_FILE_BYTES) throw invalid(`大きすぎるので保存できません（${MAX_WORKSPACE_FILE_BYTES / 1024 / 1024} MB まで）`);
    const { root, path } = await this.place(raw, true);
    if (path === root) throw invalid("ファイルの名前を指定してください");
    const st = await lstat(path).catch(() => undefined);
    if (st?.isDirectory()) throw invalid(`同じ名前のフォルダがあります: ${raw}`);
    if (st && o.create) throw conflict(`同じ名前のファイルがあります: ${raw}`);
    if (o.revision !== undefined) {
      const cur = st ? revisionOf(new Uint8Array(await readFile(path))) : undefined;
      if (cur !== o.revision) throw conflict("開いた後に、ほかで変更されています。読み込み直してください");
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    return { path: this.shown(root, path), revision: revisionOf(data) };
  }

  async mkdir(raw: string): Promise<{ path: string }> {
    const { root, path } = await this.place(raw, true);
    if (path === root) throw invalid("フォルダの名前を指定してください");
    if (await lstat(path).catch(() => undefined)) throw conflict(`同じ名前のものがあります: ${raw}`);
    await mkdir(path, { recursive: true });
    return { path: this.shown(root, path) };
  }

  /** 名前の変更と移動。行き先にすでにあれば、上書きしない */
  async move(from: string, to: string): Promise<{ path: string }> {
    const a = await this.place(from, false);
    const b = await this.place(to, false);
    if (a.path === a.root || b.path === b.root) throw invalid(`${this.label}そのものは動かせません`);
    if (!(await lstat(a.path).catch(() => undefined))) throw missing(from);
    if (await lstat(b.path).catch(() => undefined)) throw conflict(`行き先に同じ名前のものがあります: ${to}`);
    if (isInside(b.path, a.path)) throw invalid("フォルダを自分の中には動かせません");
    await mkdir(dirname(b.path), { recursive: true });
    await rename(a.path, b.path);
    return { path: this.shown(b.root, b.path) };
  }

  /** 消す。フォルダは中身ごと。リンクは、リンクだけを消す */
  async remove(raw: string): Promise<void> {
    const { root, path } = await this.place(raw, false);
    if (path === root) throw invalid(`${this.label}そのものは消せません`);
    if (!(await lstat(path).catch(() => undefined))) throw missing(raw);
    await rm(path, { recursive: true });
  }
}
