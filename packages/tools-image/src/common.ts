// 画像の提供元に共通のもの
import { upstream, type ToolField, type ToolProviderRuntime } from "@karakuri/core";

export const ASPECTS = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"] as const;
export type Aspect = (typeof ASPECTS)[number];

export interface Picture {
  mimeType: string;
  data: Uint8Array;
}

export interface ImageRequest {
  prompt: string;
  aspect: Aspect;
  /** 元にする画像 */
  references: Picture[];
}

export interface Generated {
  images: Picture[];
  /** 提供元が書き直した説明など、モデルに伝えること */
  note?: string;
}

/** テストで差し替える場所 */
export interface ImageEnv {
  openaiUrl: string;
  geminiUrl: string;
  /** agy が画像を置く場所（~/.gemini/antigravity-cli/brain） */
  agyBrainDir: string;
  /** codex の設定の場所（$CODEX_HOME か ~/.codex） */
  codexHome: string;
  /** コマンドを探す場所に足す */
  extraPath: string[];
}

export interface ImageSource {
  id: string;
  label: string;
  /** この提供元を選んだときだけ画面に出す項目 */
  fields: ToolField[];
  /** 正しくなければ KarakuriError("invalid") を投げる */
  parseConfig(raw: Record<string, unknown>): Record<string, unknown>;
  /** 登録したときと起動時の確認。お金や枠を使わずにできることだけ */
  check(p: ToolProviderRuntime, env: ImageEnv, signal: AbortSignal): Promise<void>;
  generate(p: ToolProviderRuntime, req: ImageRequest, env: ImageEnv, signal: AbortSignal): Promise<Generated>;
}

export const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 中身から形式を決める。画像でなければ undefined */
export function sniff(b: Uint8Array): string | undefined {
  const at = (i: number, ...xs: number[]) => xs.every((x, j) => b[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  return undefined;
}

export const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** base64 を画像にする。画像でなければ失敗にする */
export function decode(label: string, b64: unknown): Picture {
  if (typeof b64 !== "string" || !b64) throw upstream(`${label} の応答に画像がありませんでした`);
  const data = new Uint8Array(Buffer.from(b64, "base64"));
  const mimeType = sniff(data);
  if (!mimeType) throw upstream(`${label} から届いたものが画像ではありませんでした`);
  return { mimeType, data };
}

export async function post(label: string, url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: "error" });
  } catch (e) {
    init.signal?.throwIfAborted();
    const cause = (e as Error).cause as { code?: string } | undefined;
    throw upstream(`${label} に接続できません${cause?.code ? `（${cause.code}）` : ""}`);
  }
  const text = await res.text();
  try {
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  } catch {
    if (!res.ok) throw upstream(`${label} がエラーを返しました（HTTP ${res.status}）`);
    throw upstream(`${label} の応答を読み取れませんでした（HTTP ${res.status}）`);
  }
}

/** CLI に渡す頼み方。ほかのことをさせないよう、はっきり書く */
export function instruction(req: ImageRequest, tool: string): string {
  return [
    `Generate exactly one image with your ${tool}, then stop.`,
    "Do not run commands, read or edit files, browse the web, or do anything else.",
    `Aspect ratio: ${req.aspect}.`,
    ...(req.references.length ? [`Use the ${req.references.length} attached image(s) as the starting point or reference.`] : []),
    "When done, reply with the absolute path of the saved image file only.",
    "",
    "Image description:",
    req.prompt,
  ].join("\n");
}
