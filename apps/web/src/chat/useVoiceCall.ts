// 音声通話の中身は @karakuri/client/react の useVoiceCall。Web は、ブラウザの Web Audio とマイク、Cookie の WebSocket を渡す
import { useMemo } from "react";
import { useVoiceCall as useSharedVoiceCall, type VoiceAudio, type VoiceAudioContext, type VoiceCallController, type VoiceSocket } from "@karakuri/client/react";

export type { VoiceAgentPhase, VoiceCallController, VoiceCallState, VoiceCallTarget } from "@karakuri/client/react";

const WORKLET_CODE = `
class KarakuriMicProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length > 0) {
      this.port.postMessage(ch.slice());
    }
    return true;
  }
}
registerProcessor("karakuri-mic", KarakuriMicProcessor);
`;

/** ブラウザの AudioContext を、通話で使う形にする */
class WebVoiceContext implements VoiceAudioContext {
  readonly ctx = new AudioContext();
  private gain = this.ctx.createGain();
  private analyser = this.ctx.createAnalyser();
  private timeDomain: Uint8Array<ArrayBuffer>;
  constructor() {
    this.gain.gain.value = 1;
    this.analyser.fftSize = 256;
    this.gain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    this.timeDomain = new Uint8Array(this.analyser.fftSize);
  }
  get currentTime() {
    return this.ctx.currentTime;
  }
  get output() {
    return this.gain;
  }
  createBuffer(channels: number, length: number, rate: number) {
    return this.ctx.createBuffer(channels, length, rate);
  }
  createBufferSource() {
    return this.ctx.createBufferSource() as never;
  }
  setGain(v: number) {
    this.gain.gain.value = v;
  }
  outputLevel() {
    this.analyser.getByteTimeDomainData(this.timeDomain);
    let sumSq = 0;
    for (let i = 0; i < this.timeDomain.length; i++) {
      const v = (this.timeDomain[i]! - 128) / 128;
      sumSq += v * v;
    }
    return Math.sqrt(sumSq / this.timeDomain.length);
  }
  close() {
    void this.ctx.close().catch(() => {});
  }
}

export const webVoiceAudio: VoiceAudio = {
  unavailable: () => ((navigator.mediaDevices as MediaDevices | undefined)?.getUserMedia !== undefined ? undefined : "このブラウザではマイク入力が利用できません（HTTPS または localhost で開いてください）"),
  async createContext() {
    const c = new WebVoiceContext();
    if (c.ctx.state === "suspended") await c.ctx.resume().catch(() => {});
    return c;
  },
  async openMic(vc, onSamples) {
    const ctx = (vc as WebVoiceContext).ctx;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (err) {
      throw new Error(`マイクへのアクセスが許可されませんでした: ${(err as Error).message}`);
    }
    const source = ctx.createMediaStreamSource(stream);
    const rate = ctx.sampleRate;
    let node: AudioNode;
    // AudioWorklet を優先し、使えない環境では ScriptProcessorNode にフォールバック
    try {
      const blobUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: "application/javascript" }));
      try {
        await ctx.audioWorklet.addModule(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      const w = new AudioWorkletNode(ctx, "karakuri-mic");
      w.port.onmessage = (ev: MessageEvent<Float32Array>) => ev.data instanceof Float32Array && onSamples(ev.data, rate);
      source.connect(w);
      node = w;
    } catch {
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      sp.onaudioprocess = (ev) => onSamples(ev.inputBuffer.getChannelData(0), rate);
      source.connect(sp);
      sp.connect(silent);
      silent.connect(ctx.destination);
      node = sp;
    }
    return {
      stop() {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
        for (const track of stream.getTracks()) track.stop();
      },
      setMuted(muted) {
        for (const track of stream.getAudioTracks()) track.enabled = !muted;
      },
    };
  },
  openSocket: () => new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/v1/voice`) as unknown as VoiceSocket,
};

export function useVoiceCall(opts: { onError(err: unknown): void; onToast?(msg: string): void }): VoiceCallController {
  return useSharedVoiceCall({ ...opts, audio: useMemo(() => webVoiceAudio, []) });
}
