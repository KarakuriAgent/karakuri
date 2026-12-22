/** Focus mode の声として登録できる長さ（秒）。speech.cpp の Haas v1.5 の制限 */
export const FOCUS_VOICE_MIN_SECONDS = 0.5;
export const FOCUS_VOICE_MAX_SECONDS = 60;
/** 録音はこの長さで自動で止める */
export const FOCUS_VOICE_RECORD_SECONDS = 30;
/** 選んだファイルは、認識モデルと同じこのレートに変換してから送る */
export const FOCUS_VOICE_RATE = 16_000;

export function focusVoiceLengthProblem(seconds: number): string | undefined {
  if (seconds < FOCUS_VOICE_MIN_SECONDS) return "音声が短すぎます。5〜30 秒ほど話してください";
  if (seconds > FOCUS_VOICE_MAX_SECONDS) return `音声が長すぎます（${Math.ceil(seconds)} 秒）。${FOCUS_VOICE_MAX_SECONDS} 秒までに切り出してください`;
  return undefined;
}

export function concatFloats(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** 複数のチャンネルを平均して 1 つにする */
export function mixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const out = new Float32Array(channels[0]?.length ?? 0);
  for (const c of channels) for (let i = 0; i < out.length; i++) out[i]! += c[i]! / channels.length;
  return out;
}

/** -1..1 の音を、16 bit・モノラルの WAV にする */
export function encodeMonoWav(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i); };
  tag(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  }
  return out;
}
