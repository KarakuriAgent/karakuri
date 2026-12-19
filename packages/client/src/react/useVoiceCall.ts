// リアルタイム音声通話（WS /v1/voice。docs/voice.md）。通話の状態・字幕・承認・再生の順番はここで持ち、
// マイクと再生の部品（VoiceAudio）と WebSocket の開き方だけを Web とアプリで差し替える（docs/mobile-app.md 5 章）
import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelOverride, VoiceApprovalPrompt, VoiceClientEvent, VoiceServerEvent } from "../api";

export type VoiceCallTarget = { kind: "bot"; botId: string } | { kind: "chat"; sessionId: string };
export type VoiceAgentPhase = "listening" | "thinking" | "tool" | "speaking" | "waiting_approval";

export interface VoiceCallState {
  status: "idle" | "connecting" | "active";
  target: VoiceCallTarget | null;
  sessionId: string | null;
  phase: VoiceAgentPhase;
  phaseLabel?: string;
  userSpeaking: boolean;
  liveTranscript: string;
  micMuted: boolean;
  speakerMuted: boolean;
  elapsedSeconds: number;
  /** 0..1 の音量レベル（AI 発話中は出力音量、待機中はマイク音量） */
  level: number;
  /** 通話の中で聞いている承認。承認か拒否だけを選べる */
  approval: VoiceApprovalPrompt | null;
}

export interface VoiceCallController extends VoiceCallState {
  start(target: VoiceCallTarget, override?: ModelOverride): Promise<void>;
  stop(): void;
  toggleMicMute(): void;
  toggleSpeakerMute(): void;
  decideApproval(id: string, decision: "approve" | "deny"): void;
  isForTarget(target: VoiceCallTarget): boolean;
}

// ── 端末ごとに差し替える部品 ────────────────────────────────

/** Web Audio の、再生に使うところだけ（ブラウザと react-native-audio-api の両方にある） */
export interface VoiceBufferNode {
  buffer: unknown;
  onended: (() => void) | null | ((ev: never) => void);
  connect(n: unknown): unknown;
  disconnect(): void;
  start(when: number): void;
  stop(): void;
}
export interface VoiceAudioContext {
  readonly currentTime: number;
  createBuffer(channels: number, length: number, sampleRate: number): { duration: number; copyToChannel(src: Float32Array, ch: number): void };
  createBufferSource(): VoiceBufferNode;
  /** スピーカーの消音（0 か 1） */
  setGain(v: number): void;
  /** 再生の音を流す先（この先で音量を量る） */
  readonly output: unknown;
  /** 今の出力の音量（0..1 の RMS）。量れなければ undefined */
  outputLevel(): number | undefined;
  close(): void;
}

export interface VoiceMic {
  stop(): void;
  /** 消音の間、マイクを止める（できる端末だけ） */
  setMuted?(muted: boolean): void;
}

export interface VoiceSocket {
  readonly readyState: number;
  binaryType: string;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface VoiceAudio {
  /** マイクが使えないときの理由。使えれば undefined */
  unavailable?(): string | undefined;
  /** マイクの許可を求める。許されなければ投げる */
  requestMic?(): Promise<void>;
  createContext(): Promise<VoiceAudioContext>;
  /** マイクを開き、届いた音（-1..1）とそのサンプルレートを渡し続ける */
  openMic(ctx: VoiceAudioContext, onSamples: (floats: Float32Array, sampleRate: number) => void): Promise<VoiceMic>;
  /** /v1/voice につなぐ。認証（Cookie か Bearer）は端末側で付ける */
  openSocket(): VoiceSocket;
  /** 通話の間だけ必要な端末の準備（音の経路など）。終わったら undo を呼ぶ */
  begin?(): Promise<(() => void) | void>;
}

// ── PCM の変換 ─────────────────────────────────────────────

export const TARGET_INPUT_RATE = 24_000;
const FRAME_SAMPLES = 960; // 40ms @ 24kHz

/** 任意のサンプルレートの Float32 配列を 24kHz s16le に連続変換する */
export class FloatTo24kPcm {
  private prev = 0;
  private hasPrev = false;
  private pos = 0;
  private frameBuf = new Int16Array(FRAME_SAMPLES);
  private frameFill = 0;

  constructor(private fromRate: number) {}

  push(input: Float32Array, onFrame: (pcmBytes: Uint8Array<ArrayBuffer>, rms: number) => void, fromRate = this.fromRate): void {
    if (input.length === 0) return;
    if (fromRate !== this.fromRate) {
      this.fromRate = fromRate;
      this.hasPrev = false;
    }
    if (!this.hasPrev) {
      this.prev = input[0]!;
      this.hasPrev = true;
      this.pos = 0;
    }
    const step = this.fromRate / TARGET_INPUT_RATE;
    const read = (i: number) => (i < 0 ? this.prev : input[i]!);
    while (this.pos <= input.length - 1) {
      const i0 = Math.floor(this.pos);
      const frac = this.pos - i0;
      const s0 = read(i0);
      const s1 = i0 + 1 < input.length ? read(i0 + 1) : s0;
      const v = s0 + (s1 - s0) * frac;
      this.frameBuf[this.frameFill++] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
      if (this.frameFill >= FRAME_SAMPLES) this.emit(onFrame);
      this.pos += step;
    }
    this.prev = input[input.length - 1]!;
    this.pos -= input.length;
  }

  private emit(onFrame: (pcmBytes: Uint8Array<ArrayBuffer>, rms: number) => void): void {
    let sumSq = 0;
    for (let i = 0; i < this.frameFill; i++) {
      const n = this.frameBuf[i]! / 32768;
      sumSq += n * n;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, this.frameFill));
    const copy = new Int16Array(this.frameFill);
    copy.set(this.frameBuf.subarray(0, this.frameFill));
    this.frameFill = 0;
    onFrame(new Uint8Array(copy.buffer), rms);
  }
}

/** s16le の続きを Float32 にする。奇数バイトの端は次へ持ち越す */
export function pcm16ToFloat(raw: Uint8Array, carry: number | null): { floats: Float32Array; carry: number | null } {
  let aligned: Uint8Array;
  let next: number | null;
  if (carry !== null) {
    const total = 1 + raw.byteLength;
    const even = total & ~1;
    aligned = new Uint8Array(even);
    if (even > 0) {
      aligned[0] = carry;
      aligned.set(raw.subarray(0, even - 1), 1);
    }
    next = total & 1 ? raw[raw.byteLength - 1]! : null;
  } else {
    const even = raw.byteLength & ~1;
    aligned = raw.subarray(0, even);
    next = raw.byteLength & 1 ? raw[raw.byteLength - 1]! : null;
  }
  const samples = aligned.byteLength >> 1;
  const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  const floats = new Float32Array(samples);
  for (let i = 0; i < samples; i++) floats[i] = view.getInt16(i * 2, true) / 32768;
  return { floats, carry: next };
}

interface ActiveSegmentPlayback {
  segmentId: number;
  sampleRate: number;
  carryByte: number | null;
  firstScheduled: boolean;
  endedFromServer: boolean;
  nodes: Set<VoiceBufferNode>;
  timers: Set<ReturnType<typeof setTimeout>>;
}

const IDLE: VoiceCallState = {
  status: "idle",
  target: null,
  sessionId: null,
  phase: "listening",
  userSpeaking: false,
  liveTranscript: "",
  micMuted: false,
  speakerMuted: false,
  elapsedSeconds: 0,
  level: 0,
  approval: null,
};

const OPEN = 1;

export function useVoiceCall(opts: { audio: VoiceAudio; onError(err: unknown): void; onToast?(msg: string): void }): VoiceCallController {
  const [state, setState] = useState<VoiceCallState>(IDLE);

  const onErrorRef = useRef(opts.onError);
  onErrorRef.current = opts.onError;
  const onToastRef = useRef(opts.onToast);
  onToastRef.current = opts.onToast;
  const audioRef = useRef(opts.audio);
  audioRef.current = opts.audio;

  const wsRef = useRef<VoiceSocket | null>(null);
  const ctxRef = useRef<VoiceAudioContext | null>(null);
  const micRef = useRef<VoiceMic | null>(null);
  const undoRef = useRef<(() => void) | null>(null);

  const micMutedRef = useRef(false);
  const speakerMutedRef = useRef(false);
  const micRmsRef = useRef(0);
  const phaseRef = useRef<VoiceAgentPhase>("listening");

  const playCursorRef = useRef(0);
  const currentSegRef = useRef<ActiveSegmentPlayback | null>(null);
  const segmentsRef = useRef(new Map<number, ActiveSegmentPlayback>());
  const transcriptClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const levelTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtMsRef = useRef<number>(0);
  /** 始め直したら、前の start の続きは捨てる */
  const generationRef = useRef(0);

  const sendWs = useCallback((ev: VoiceClientEvent) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === OPEN) ws.send(JSON.stringify(ev));
  }, []);

  const clearPlayback = useCallback(() => {
    for (const seg of segmentsRef.current.values()) {
      for (const t of seg.timers) clearTimeout(t);
      seg.timers.clear();
      for (const n of seg.nodes) {
        n.onended = null;
        try {
          n.stop();
          n.disconnect();
        } catch {
          // ignore
        }
      }
      seg.nodes.clear();
    }
    segmentsRef.current.clear();
    currentSegRef.current = null;
    playCursorRef.current = ctxRef.current?.currentTime ?? 0;
  }, []);

  const teardown = useCallback(() => {
    generationRef.current++;
    clearPlayback();
    for (const r of [transcriptClearTimerRef, tickTimerRef, levelTimerRef]) {
      if (r.current) {
        clearTimeout(r.current as ReturnType<typeof setTimeout>);
        clearInterval(r.current as ReturnType<typeof setInterval>);
        r.current = null;
      }
    }
    micRef.current?.stop();
    micRef.current = null;
    if (ctxRef.current) {
      try {
        ctxRef.current.close();
      } catch {
        // ignore
      }
      ctxRef.current = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: "session.stop" } satisfies VoiceClientEvent));
        ws.close(1000, "hangup");
      } catch {
        // ignore
      }
    }
    undoRef.current?.();
    undoRef.current = null;
    micMutedRef.current = false;
    speakerMutedRef.current = false;
    micRmsRef.current = 0;
    phaseRef.current = "listening";
    setState(IDLE);
  }, [clearPlayback]);

  useEffect(() => teardown, [teardown]);

  const schedulePcmChunk = useCallback(
    (rawBytes: Uint8Array) => {
      const ctx = ctxRef.current;
      const seg = currentSegRef.current;
      if (!ctx || !seg || rawBytes.byteLength === 0) return;
      const { floats, carry } = pcm16ToFloat(rawBytes, seg.carryByte);
      seg.carryByte = carry;
      if (floats.length === 0) return;

      const buffer = ctx.createBuffer(1, floats.length, seg.sampleRate);
      buffer.copyToChannel(floats, 0);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.output);

      const startAt = Math.max(ctx.currentTime + 0.015, playCursorRef.current);
      playCursorRef.current = startAt + buffer.duration;
      seg.nodes.add(node);

      if (!seg.firstScheduled) {
        seg.firstScheduled = true;
        const delayMs = Math.max(0, Math.round((startAt - ctx.currentTime) * 1000));
        const t = setTimeout(() => {
          seg.timers.delete(t);
          sendWs({ type: "tts.played", segmentId: seg.segmentId });
        }, delayMs);
        seg.timers.add(t);
      }

      node.onended = () => {
        seg.nodes.delete(node);
        if (seg.endedFromServer && seg.nodes.size === 0) {
          segmentsRef.current.delete(seg.segmentId);
          sendWs({ type: "tts.playback_finished", segmentId: seg.segmentId });
        }
      };
      node.start(startAt);
    },
    [sendWs],
  );

  const onServerEvent = useCallback(
    (msg: VoiceServerEvent) => {
      switch (msg.type) {
        case "session.ready": {
          startedAtMsRef.current = Date.now();
          setState((cur) => ({ ...cur, status: "active", sessionId: msg.sessionId, elapsedSeconds: 0 }));
          if (tickTimerRef.current) clearInterval(tickTimerRef.current);
          tickTimerRef.current = setInterval(() => {
            setState((cur) => (cur.status === "active" ? { ...cur, elapsedSeconds: Math.floor((Date.now() - startedAtMsRef.current) / 1000) } : cur));
          }, 1000);
          break;
        }
        case "user.speech_started":
          setState((cur) => ({ ...cur, userSpeaking: true }));
          break;
        case "user.transcript": {
          if (transcriptClearTimerRef.current) {
            clearTimeout(transcriptClearTimerRef.current);
            transcriptClearTimerRef.current = null;
          }
          if (!msg.final) setState((cur) => ({ ...cur, userSpeaking: true, liveTranscript: msg.text }));
          else if (!msg.text.trim()) setState((cur) => ({ ...cur, userSpeaking: false, liveTranscript: "" }));
          else {
            setState((cur) => ({ ...cur, userSpeaking: false, liveTranscript: msg.text }));
            // 確定メッセージが履歴に反映されるまでのわずかな隙間だけ残して消す
            transcriptClearTimerRef.current = setTimeout(() => setState((cur) => ({ ...cur, liveTranscript: "" })), 900);
          }
          break;
        }
        case "agent.status":
          phaseRef.current = msg.phase;
          setState((cur) => ({ ...cur, phase: msg.phase, phaseLabel: msg.label, ...(msg.phase !== "listening" ? { userSpeaking: false } : {}) }));
          break;
        case "tts.segment_start": {
          const seg: ActiveSegmentPlayback = { segmentId: msg.segmentId, sampleRate: msg.sampleRate, carryByte: null, firstScheduled: false, endedFromServer: false, nodes: new Set(), timers: new Set() };
          currentSegRef.current = seg;
          segmentsRef.current.set(msg.segmentId, seg);
          break;
        }
        case "tts.segment_end": {
          const seg = segmentsRef.current.get(msg.segmentId);
          if (seg) {
            seg.endedFromServer = true;
            if (seg.nodes.size === 0) {
              segmentsRef.current.delete(seg.segmentId);
              sendWs({ type: "tts.playback_finished", segmentId: seg.segmentId });
            }
          }
          if (currentSegRef.current?.segmentId === msg.segmentId) currentSegRef.current = null;
          break;
        }
        case "tts.clear":
          clearPlayback();
          break;
        case "session.ended":
          if (msg.reason === "error" && msg.message) onErrorRef.current(new Error(msg.message));
          else if (msg.reason === "farewell") onToastRef.current?.("通話を終了しました");
          teardown();
          break;
        case "approval.prompt":
          setState((cur) => ({ ...cur, approval: msg.approval }));
          break;
        case "approval.closed":
          setState((cur) => (cur.approval?.id === msg.approvalId ? { ...cur, approval: null } : cur));
          break;
        case "error":
          onErrorRef.current(new Error(msg.message));
          break;
      }
    },
    [clearPlayback, sendWs, teardown],
  );

  const start = useCallback(
    async (target: VoiceCallTarget, override?: ModelOverride) => {
      teardown();
      const gen = generationRef.current;
      const audio = audioRef.current;
      const why = audio.unavailable?.();
      if (why) {
        onErrorRef.current(new Error(why));
        return;
      }
      setState((cur) => ({ ...cur, status: "connecting", target, sessionId: target.kind === "chat" ? target.sessionId : null, phase: "listening", phaseLabel: undefined, liveTranscript: "", elapsedSeconds: 0 }));

      try {
        await audio.requestMic?.();
        const undo = await audio.begin?.();
        if (undo) undoRef.current = undo;
        if (gen !== generationRef.current) return undo?.();
        const ctx = await audio.createContext();
        if (gen !== generationRef.current) return ctx.close();
        ctxRef.current = ctx;
        playCursorRef.current = ctx.currentTime;
        const converter = new FloatTo24kPcm(TARGET_INPUT_RATE);
        const mic = await audio.openMic(ctx, (floats, rate) => {
          if (micMutedRef.current) {
            micRmsRef.current = 0;
            return;
          }
          converter.push(
            floats,
            (pcmBytes, rms) => {
              micRmsRef.current = rms;
              const ws = wsRef.current;
              if (ws && ws.readyState === OPEN) ws.send(pcmBytes);
            },
            rate,
          );
        });
        if (gen !== generationRef.current) return mic.stop();
        micRef.current = mic;
      } catch (err) {
        if (gen !== generationRef.current) return;
        teardown();
        onErrorRef.current(new Error(`マイクを使えませんでした: ${(err as Error).message}`));
        return;
      }

      const ws = audio.openSocket();
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;
      ws.onopen = () => ws.send(JSON.stringify({ type: "session.start", target, inputSampleRate: TARGET_INPUT_RATE, ...(override ? { override } : {}) } satisfies VoiceClientEvent));
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) return schedulePcmChunk(new Uint8Array(ev.data));
        if (typeof ev.data !== "string") return;
        try {
          onServerEvent(JSON.parse(ev.data) as VoiceServerEvent);
        } catch {
          // 形の違うものは無視する
        }
      };
      ws.onerror = () => {
        if (wsRef.current === ws) {
          onErrorRef.current(new Error("音声通話サーバーとの接続に失敗しました"));
          teardown();
        }
      };
      ws.onclose = () => {
        if (wsRef.current === ws) teardown();
      };

      // アバターのリングの動きに使う音量（約 20fps）
      let smoothed = 0;
      levelTimerRef.current = setInterval(() => {
        let targetLevel = micRmsRef.current * 3.2;
        if (phaseRef.current === "speaking" && !speakerMutedRef.current) {
          const out = ctxRef.current?.outputLevel();
          if (out !== undefined) targetLevel = out * 3.5;
        }
        smoothed = smoothed * 0.65 + Math.min(1, Math.max(0, targetLevel)) * 0.35;
        setState((cur) => (Math.abs(cur.level - smoothed) > 0.015 ? { ...cur, level: smoothed } : cur));
      }, 50);
    },
    [onServerEvent, schedulePcmChunk, teardown],
  );

  const toggleMicMute = useCallback(() => {
    const next = !micMutedRef.current;
    micMutedRef.current = next;
    micRef.current?.setMuted?.(next);
    sendWs({ type: "input.mute", muted: next });
    setState((cur) => ({ ...cur, micMuted: next, ...(next ? { userSpeaking: false } : {}) }));
  }, [sendWs]);

  const toggleSpeakerMute = useCallback(() => {
    const next = !speakerMutedRef.current;
    speakerMutedRef.current = next;
    ctxRef.current?.setGain(next ? 0 : 1);
    setState((cur) => ({ ...cur, speakerMuted: next }));
  }, []);

  const decideApproval = useCallback(
    (id: string, decision: "approve" | "deny") => {
      sendWs({ type: "approval.decide", approvalId: id, decision });
      setState((cur) => (cur.approval?.id === id ? { ...cur, approval: null } : cur));
    },
    [sendWs],
  );

  const isForTarget = useCallback(
    (t: VoiceCallTarget) => {
      if (!state.target || state.status === "idle") return false;
      if (t.kind === "bot" && state.target.kind === "bot") return t.botId === state.target.botId;
      if (t.kind === "chat" && state.target.kind === "chat") return t.sessionId === (state.sessionId ?? state.target.sessionId);
      return false;
    },
    [state.sessionId, state.status, state.target],
  );

  return { ...state, start, stop: teardown, toggleMicMute, toggleSpeakerMute, decideApproval, isForTarget };
}
