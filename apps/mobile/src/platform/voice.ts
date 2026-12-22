// 音声通話のマイクと再生（AudioPort。docs/mobile-app.md 5 章「音声通話」）。
// react-native-audio-api は Web Audio と同じ形なので、再生の順番の決め方は Web と同じ（@karakuri/client の useVoiceCall）
import { AudioContext, AudioManager, AudioRecorder, decodeAudioData, RecordingNotificationManager } from "react-native-audio-api";
import type { VoiceAudio, VoiceAudioContext, VoiceSocket } from "@karakuri/client/react";

/** 通話中の通知。出している間はフォアグラウンドサービスになり、画面を消しても・ほかのアプリに移っても通話が続く */
const callNotice = {
  title: "karakuri と通話中",
  contentText: "押すとアプリに戻ります",
  smallIconResourceName: "ic_karakuri_tile",
  showStopAction: true,
  stopActionTitle: "通話を終了",
  pauseActionTitle: "マイクを消音",
  resumeActionTitle: "消音を解除",
  usesChronometer: true,
  deepLinkUri: "app.karakuri.mobile:///",
};

class MobileVoiceContext implements VoiceAudioContext {
  // 通話用の経路（エコーを消す）。音はスピーカーから出す
  readonly ctx = new AudioContext({ androidOutputProfile: "voiceCommunication" });
  private gain = this.ctx.createGain();
  private analyser = this.ctx.createAnalyser();
  private timeDomain: Uint8Array;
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

/** server はサーバーの URL、headers は Bearer */
export function mobileVoiceAudio(server: string, headers: () => Record<string, string>): VoiceAudio {
  return {
    async requestMic() {
      if ((await AudioManager.requestRecordingPermissions()) !== "Granted") throw new Error("マイクが許可されていません。端末の設定で、karakuri のマイクを許可してください");
    },
    async begin() {
      AudioManager.setSystemOptions({ android: { mode: "inCommunication", communicationDevice: "speaker" } });
      await AudioManager.setAudioSessionActivity(true).catch(() => {});
      // 通知を出している間はフォアグラウンドサービスになり、画面を消しても・ほかのアプリに移っても通話が続く
      await RecordingNotificationManager.show(callNotice).catch(() => {});
      return () => {
        void RecordingNotificationManager.hide().catch(() => {});
        AudioManager.setSystemOptions({ android: { communicationDevice: "systemDefault" } });
        void AudioManager.setAudioSessionActivity(false).catch(() => {});
      };
    },
    async createContext() {
      const c = new MobileVoiceContext();
      if (c.ctx.state === "suspended") await c.ctx.resume().catch(() => {});
      return c;
    },
    async openMic(_ctx, onSamples) {
      const rec = new AudioRecorder({ androidInputPreset: "voiceCommunication" });
      rec.onAudioReady({ sampleRate: 24_000, bufferLength: 960, channelCount: 1 }, (e) => onSamples(e.buffer.getChannelData(0), e.buffer.sampleRate));
      const r = await rec.start();
      if (r && typeof r === "object" && "status" in r && (r as { status: string }).status === "error") throw new Error((r as { message?: string }).message ?? "録音を始められませんでした");
      let muted = false;
      return {
        stop() {
          rec.clearOnAudioReady();
          void rec.stop().catch(() => {});
        },
        setMuted(m) {
          if (m === muted) return;
          muted = m;
          void (m ? rec.pause() : rec.resume()).catch(() => {});
          // 通知のボタンも、消音の状態に合わせる
          void RecordingNotificationManager.show({ ...callNotice, paused: m }).catch(() => {});
        },
      };
    },
    openSocket() {
      const url = server.replace(/^http/, "ws") + "/v1/voice";
      // React Native の WebSocket は、3 つ目の引数でヘッダーを付けられる
      return new (WebSocket as unknown as new (u: string, p: string[], o: { headers: Record<string, string> }) => VoiceSocket)(url, [], { headers: headers() });
    },
  };
}

/** 端末の音声ファイルをほどく */
export async function decodeAudioFile(uri: string, sampleRate: number) {
  const buf = await decodeAudioData(uri, sampleRate);
  return { channels: Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)), sampleRate: buf.sampleRate };
}
