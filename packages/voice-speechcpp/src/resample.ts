// ストリーミング PCM（s16le mono）のサンプルレート変換と、奇数バイト境界のアライメント保持

const clamp16 = (v: number) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v | 0);

/**
 * ストリーミングで届く任意のバイト長のチャンクを、2 バイト境界（int16 little-endian）に揃えつつ
 * 指定サンプルレートへ連続的にリサンプルする。チャンク間の位相と直前サンプルを保持するためクリック音が出ない。
 */
export class StreamingPcmResampler {
  private carryByte: number | null = null;
  private prevSample: number | null = null;
  /** 入力サンプル座標での次の出力位置（prevSample を index -1、現在の先頭を index 0 とする） */
  private pos = 0;

  constructor(
    readonly fromRate: number,
    readonly toRate: number,
  ) {}

  push(chunk: Uint8Array): Uint8Array {
    if (chunk.byteLength === 0) return new Uint8Array(0);

    // 1. 2 バイト境界の復元
    let aligned: Uint8Array;
    if (this.carryByte !== null) {
      const total = 1 + chunk.byteLength;
      const evenLen = total & ~1;
      aligned = new Uint8Array(evenLen);
      if (evenLen > 0) {
        aligned[0] = this.carryByte;
        aligned.set(chunk.subarray(0, evenLen - 1), 1);
      }
      this.carryByte = total & 1 ? chunk[chunk.byteLength - 1]! : null;
    } else {
      const evenLen = chunk.byteLength & ~1;
      aligned = chunk.subarray(0, evenLen);
      this.carryByte = chunk.byteLength & 1 ? chunk[chunk.byteLength - 1]! : null;
    }

    const inSamples = aligned.byteLength >> 1;
    if (inSamples === 0) return new Uint8Array(0);

    if (this.fromRate === this.toRate) {
      // コピーを返し、元バッファ参照を引きずらない
      return new Uint8Array(aligned);
    }

    const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
    const readIn = (idx: number): number => {
      if (idx < 0) return this.prevSample ?? view.getInt16(0, true);
      return view.getInt16(idx * 2, true);
    };

    if (this.prevSample === null) {
      this.prevSample = view.getInt16(0, true);
      this.pos = 0;
    }

    const step = this.fromRate / this.toRate;
    // 最大出力サンプル数の見積もり
    const maxOut = Math.ceil((inSamples - this.pos + 1) / step) + 2;
    const outBuf = new ArrayBuffer(Math.max(0, maxOut) * 2);
    const outView = new DataView(outBuf);
    let outCount = 0;

    // index i と i + 1 の間で線形補間できる範囲（pos <= inSamples - 1）を出力
    while (this.pos <= inSamples - 1) {
      const i0 = Math.floor(this.pos);
      const frac = this.pos - i0;
      const s0 = readIn(i0);
      const s1 = i0 + 1 < inSamples ? readIn(i0 + 1) : s0;
      const sample = clamp16(Math.round(s0 + (s1 - s0) * frac));
      outView.setInt16(outCount * 2, sample, true);
      outCount++;
      this.pos += step;
    }

    this.prevSample = view.getInt16((inSamples - 1) * 2, true);
    this.pos -= inSamples;
    return new Uint8Array(outBuf, 0, outCount * 2);
  }

  reset(): void {
    this.carryByte = null;
    this.prevSample = null;
    this.pos = 0;
  }
}

/** s16le mono PCM から WAV バイト列を組み立てる */
export function buildMonoS16Wav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const dataLen = pcm.byteLength & ~1;
  const out = new Uint8Array(44 + dataLen);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  v.setUint32(4, 36 + dataLen, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  v.setUint32(16, 16, true); // PCM fmt chunk size
  v.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  v.setUint16(22, 1, true); // NumChannels = 1
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // ByteRate
  v.setUint16(32, 2, true); // BlockAlign
  v.setUint16(34, 16, true); // BitsPerSample
  out.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  v.setUint32(40, dataLen, true);
  out.set(pcm.subarray(0, dataLen), 44);
  return out;
}
