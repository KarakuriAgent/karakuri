// ファイルを本体の受け取り口（/v1/uploads）へ送る（docs/uploads.md）。Web とアプリで共有する。
// UPLOAD_CHUNK_BYTES 以下なら 1 回で、大きければその大きさずつ分けて送る
import { ApiError, type UploadInfo } from "./api";

/** 1 回で送る大きさ。サーバー（apps/server/src/uploads.ts）と同じ値 */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
/** 1 つのファイルの上限。サーバーと同じ値 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
/** 1 つの分を送り直す回数 */
const RETRIES = 3;

/** 送るもの。Web は File（Blob）、アプリはバイト列から作る */
export interface UploadSource {
  name: string;
  mimeType: string;
  size: number;
  slice(start: number, end: number): Blob | Uint8Array<ArrayBuffer>;
}

export function blobSource(file: Blob, name = (file as Blob & { name?: string }).name ?? "file"): UploadSource {
  return { name, mimeType: file.type, size: file.size, slice: (a, b) => file.slice(a, b) };
}

export function bytesSource(bytes: Uint8Array<ArrayBuffer>, name: string, mimeType: string): UploadSource {
  return { name, mimeType, size: bytes.byteLength, slice: (a, b) => bytes.slice(a, b) };
}

/** base64 の中身から作る（アプリの画像選択や、定型文の画像） */
export function base64Source(data: string, name: string, mimeType: string): UploadSource {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytesSource(bytes, name, mimeType);
}

type UploadApi = {
  beginUpload(o: { name: string; size: number; mimeType: string; plugin?: string }, chunk: Blob | Uint8Array<ArrayBuffer>): Promise<UploadInfo>;
  appendUpload(id: string, offset: number, chunk: Blob | Uint8Array<ArrayBuffer>, plugin?: string): Promise<UploadInfo>;
};

/** 送り直してよい失敗か。通信が切れた・サーバーが一時的に答えられないときだけ */
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 429;

export async function uploadFile(api: UploadApi, src: UploadSource, o: { plugin?: string; onProgress?(received: number, size: number): void } = {}): Promise<UploadInfo> {
  if (src.size > MAX_UPLOAD_BYTES) throw new ApiError(400, "invalid", `ファイルが大きすぎます。${MAX_UPLOAD_BYTES / 1024 / 1024} MB までです`);
  const attempt = async <T>(fn: () => Promise<T>): Promise<T> => {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (i >= RETRIES || !retryable(e)) throw e;
        await new Promise((r) => setTimeout(r, 500 * 2 ** i));
      }
    }
  };
  const first = Math.min(src.size, UPLOAD_CHUNK_BYTES);
  let info = await attempt(() => api.beginUpload({ name: src.name, size: src.size, mimeType: src.mimeType, ...(o.plugin ? { plugin: o.plugin } : {}) }, src.slice(0, first)));
  o.onProgress?.(info.received, src.size);
  while (!info.done) {
    const at = info.received;
    try {
      info = await attempt(() => api.appendUpload(info.id, at, src.slice(at, Math.min(src.size, at + UPLOAD_CHUNK_BYTES)), o.plugin));
    } catch (e) {
      // 届いていたのに返事だけ失われたときは、サーバーの言う位置から続ける
      const received = e instanceof ApiError && e.status === 409 ? (e.details as { received?: unknown } | undefined)?.received : undefined;
      if (typeof received !== "number" || received <= at) throw e;
      info = { ...info, received };
    }
    o.onProgress?.(info.received, src.size);
  }
  return info;
}
