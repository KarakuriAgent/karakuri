// 画面から送られたファイルの受け取り口（docs/uploads.md）。
// 小さいものは 1 回で、大きいものは UPLOAD_CHUNK_BYTES ずつ分けて受け取り、そろったら ID で渡す。
// Cloudflare などを挟んでも、1 回の大きさと時間が上限に当たらないようにするため
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { KarakuriError } from "@karakuri/core";

/** 1 回で受け取る大きさの上限。これより大きいファイルは分けて送る。画面側（packages/client/src/uploads.ts）と同じ値 */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
/** 会話に付ける画像 1 枚の上限 */
export const MAX_ATTACHED_IMAGE_BYTES = 20 * 1024 * 1024;
/** 1 つのファイルの上限 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
/** 送りかけのまま止まったものを消すまで */
const PARTIAL_TTL_MS = 60 * 60_000;
/** そろったまま使われなかったものを消すまで */
const DONE_TTL_MS = 24 * 60 * 60_000;
const MAX_NAME = 200;

/** 誰のためのファイルか。"app" は本体の画面（会話の添付など）、それ以外はプラグインの ID */
export type UploadOwner = "app" | `plugin:${string}`;

export interface UploadInfo {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** 受け取った大きさ。size と同じならそろっている */
  received: number;
  done: boolean;
}

interface Meta extends Omit<UploadInfo, "received" | "done"> {
  owner: UploadOwner;
  createdAt: number;
  doneAt?: number;
}

const ID = /^upl_[0-9a-f]{32}$/;
const invalid = (message: string) => new KarakuriError("invalid", message);
const gone = (id: string) => new KarakuriError("not_found", `ファイル '${id}' はありません。期限が切れたか、もう使われました`, { resource: "upload", id });

/** 名前からフォルダの区切りや制御文字を除く。空になったら file */
export function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const s = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_NAME);
  return s && s !== "." && s !== ".." ? s : "file";
}

export class UploadStore {
  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  /** 受け取りを始める。first が size と同じ長さなら、その場でそろう */
  begin(o: { name: string; mimeType: string; size: number; owner: UploadOwner }, first: Uint8Array): UploadInfo {
    if (!Number.isSafeInteger(o.size) || o.size < 0) throw invalid("size が正しくありません");
    if (o.size > MAX_UPLOAD_BYTES) throw invalid(`ファイルが大きすぎます。${MAX_UPLOAD_BYTES / 1024 / 1024} MB までです`);
    if (first.byteLength > o.size) throw invalid("size より多く送られました");
    this.sweep();
    const id = `upl_${randomBytes(16).toString("hex")}`;
    const at = join(this.dir, id);
    mkdirSync(at, { mode: 0o700 });
    const meta: Meta = { id, name: cleanName(o.name), mimeType: /^[\w.+-]+\/[\w.+-]+$/.test(o.mimeType) ? o.mimeType.toLowerCase() : "application/octet-stream", size: o.size, owner: o.owner, createdAt: this.now() };
    writeFileSync(join(at, "data"), first, { mode: 0o600 });
    return this.finish(meta, first.byteLength);
  }

  /** 続きを受け取る。offset は受け取り済みの大きさと同じであること（送り直しは、同じ offset からやり直す） */
  append(id: string, offset: number, bytes: Uint8Array, owner: UploadOwner): UploadInfo {
    const meta = this.meta(id);
    if (!meta || meta.owner !== owner) throw gone(id);
    if (meta.doneAt !== undefined) throw invalid("もう受け取り終わっています");
    const file = join(this.dir, id, "data");
    const fd = openSync(file, "r+");
    try {
      const received = fstatSync(fd).size;
      if (offset !== received) throw new KarakuriError("conflict", `続きは ${received} バイト目からです`, { received });
      if (received + bytes.byteLength > meta.size) throw invalid("size より多く送られました");
      writeSync(fd, bytes, 0, bytes.byteLength, received);
      return this.finish(meta, received + bytes.byteLength);
    } finally {
      closeSync(fd);
    }
  }

  /** そろったファイル。持ち主が違う、まだそろっていない、期限が切れたものは undefined */
  get(id: string, owner: UploadOwner): (UploadInfo & { path: string }) | undefined {
    const meta = this.meta(id);
    if (meta?.doneAt === undefined || meta.owner !== owner || this.now() - meta.doneAt > DONE_TTL_MS) return undefined;
    return { ...this.info(meta, meta.size), path: join(this.dir, id, "data") };
  }

  /** 中身を読んで消す（会話に付けた画像など、本体が使い切るもの） */
  take(id: string, owner: UploadOwner): UploadInfo & { data: Buffer } {
    const f = this.get(id, owner);
    if (!f) throw gone(id);
    const data = readFileSync(f.path);
    this.remove(id, owner);
    const { path: _path, ...info } = f;
    return { ...info, data };
  }

  remove(id: string, owner: UploadOwner): boolean {
    const meta = this.meta(id);
    if (!meta || meta.owner !== owner) return false;
    rmSync(join(this.dir, id), { recursive: true, force: true });
    return true;
  }

  /** 期限の切れたものを消す */
  sweep(): void {
    const now = this.now();
    for (const id of readdirSync(this.dir)) {
      if (!ID.test(id)) continue;
      const meta = this.meta(id);
      const old = !meta ? now - statSync(join(this.dir, id)).mtimeMs > PARTIAL_TTL_MS : meta.doneAt !== undefined ? now - meta.doneAt > DONE_TTL_MS : now - meta.createdAt > PARTIAL_TTL_MS;
      if (old) rmSync(join(this.dir, id), { recursive: true, force: true });
    }
  }

  private finish(meta: Meta, received: number): UploadInfo {
    if (received === meta.size) meta.doneAt = this.now();
    // 書きかけを読まれないよう、別名で書いてから置き換える
    const file = join(this.dir, meta.id, "meta.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(meta), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    return this.info(meta, received);
  }

  private info(meta: Meta, received: number): UploadInfo {
    return { id: meta.id, name: meta.name, mimeType: meta.mimeType, size: meta.size, received, done: received === meta.size };
  }

  private meta(id: string): Meta | undefined {
    if (!ID.test(id)) return undefined;
    const file = join(this.dir, id, "meta.json");
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Meta;
    } catch {
      return undefined;
    }
  }
}
