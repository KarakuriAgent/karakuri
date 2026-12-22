import { createHash } from "node:crypto";
import { invalid } from "@karakuri/core";

/** 1 ファイルあたりの最大サイズ（100 MB） */
export const MAX_GGUF_BYTES = 100 * 1024 * 1024;

/** GGUF マジックヘッダー "GGUF" (0x47 0x47 0x55 0x46) */
export function assertValidGguf(bytes: Uint8Array, label = "モデルファイル"): void {
  if (bytes.byteLength < 8) {
    throw invalid(`${label} が小さすぎます（有効な GGUF ファイルではありません）`);
  }
  if (bytes.byteLength > MAX_GGUF_BYTES) {
    throw invalid(`${label} のサイズが上限（100 MB）を超えています`);
  }
  if (bytes[0] !== 0x47 || bytes[1] !== 0x47 || bytes[2] !== 0x55 || bytes[3] !== 0x46) {
    throw invalid(`${label} は GGUF 形式ではありません（先頭ヘッダーが GGUF と一致しません）`);
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const CUSTOM_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function normalizeCustomModelId(rawId: string | undefined, fallbackName: string): string {
  const candidate = (rawId ?? fallbackName)
    .trim()
    .toLowerCase()
    .replace(/\.gguf$/i, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-")
    .slice(0, 64);
  if (!candidate || !CUSTOM_ID_RE.test(candidate)) {
    throw invalid("モデル ID は小文字英数字と . _ - のみ使用できます");
  }
  return candidate;
}

/**
 * 保存するモデルの ID。指定がなければ表示名、ファイル名の順に作る。日本語を含む名前からは作らない
 * （「ひかり v2」と「かなで v2」がどちらも v2 になる）。どちらからも作れなければ中身から決める
 */
export function customModelIdFor(id: string | undefined, name: string, filename: string, sha256: string): string {
  if (id?.trim()) return normalizeCustomModelId(id, name);
  for (const from of [name, filename]) {
    // eslint-disable-next-line no-control-regex
    if (!from.trim() || /[^\x00-\x7f]/.test(from)) continue;
    try {
      return normalizeCustomModelId(undefined, from);
    } catch {
      // 記号だけの名前など。次の候補へ
    }
  }
  return `model-${sha256.slice(0, 8)}`;
}

export function float32ToS16lePcm(audio: Float32Array): Uint8Array {
  const buf = new ArrayBuffer(audio.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < audio.length; i++) {
    const clamped = Math.max(-1, Math.min(1, audio[i]!));
    const sample = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, sample, true);
  }
  return new Uint8Array(buf);
}

/** 16bit mono PCM に RIFF/WAVE ヘッダーを付与する */
export function buildMonoS16Wav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const dataBytes = pcm.byteLength;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + dataBytes, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, dataBytes, true);
  wav.set(pcm, 44);
  return wav;
}
