import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelOverride, VoiceApprovalPrompt, VoiceClientEvent, VoiceServerEvent } from "../lib/api";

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

const TARGET_INPUT_RATE = 24_000;
const FRAME_SAMPLES = 960; // 40ms @ 24kHz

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

/** 任意の AudioContext sampleRate の Float32 配列を 24kHz s16le に連続変換する */
class FloatTo24kPcm {
  private prev = 0;
  private hasPrev = false;
  private pos = 0;
  private frameBuf = new Int16Array(FRAME_SAMPLES);
  private frameFill = 0;

  constructor(private readonly fromRate: number) {}

  push(input: Float32Array, onFrame: (pcmBytes: Uint8Array<ArrayBuffer>, rms: number) => void): void {
    if (input.length === 0) return;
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
      const clamped = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
      this.frameBuf[this.frameFill++] = clamped;
      if (this.frameFill >= FRAME_SAMPLES) {
        this.emit(onFrame);
      }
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

interface ActiveSegmentPlayback {
  segmentId: number;
  sampleRate: number;
  carryByte: number | null;
  firstScheduled: boolean;
  endedFromServer: boolean;
  lastNode: AudioBufferSourceNode | null;
  nodes: Set<AudioBufferSourceNode>;
  timers: Set<ReturnType<typeof setTimeout>>;
}

export function useVoiceCall(opts: { onError(err: unknown): void; onToast?(msg: string): void }): VoiceCallController {
  const [state, setState] = useState<VoiceCallState>({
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
  });

  const onErrorRef = useRef(opts.onError);
  onErrorRef.current = opts.onError;
  const onToastRef = useRef(opts.onToast);
  onToastRef.current = opts.onToast;

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const workletNodeRef = useRef<AudioNode | null>(null);

  const micMutedRef = useRef(false);
  const speakerMutedRef = useRef(false);
  const micRmsRef = useRef(0);
  const phaseRef = useRef<VoiceAgentPhase>("listening");

  const playCursorRef = useRef(0);
  const currentSegRef = useRef<ActiveSegmentPlayback | null>(null);
  const segmentsRef = useRef(new Map<number, ActiveSegmentPlayback>());
  const transcriptClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rafRef = useRef<number | null>(null);
  const startedAtMsRef = useRef<number>(0);

  const sendWs = useCallback((ev: VoiceClientEvent) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(ev));
    }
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
    if (audioCtxRef.current) {
      playCursorRef.current = audioCtxRef.current.currentTime;
    } else {
      playCursorRef.current = 0;
    }
  }, []);

  const teardown = useCallback(() => {
    clearPlayback();
    if (transcriptClearTimerRef.current) {
      clearTimeout(transcriptClearTimerRef.current);
      transcriptClearTimerRef.current = null;
    }
    if (tickTimerRef.current) {
      clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      workletNodeRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    gainNodeRef.current = null;
    analyserRef.current = null;
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "session.stop" } satisfies VoiceClientEvent));
        }
        ws.close(1000, "hangup");
      } catch {
        // ignore
      }
    }
    micMutedRef.current = false;
    speakerMutedRef.current = false;
    micRmsRef.current = 0;
    phaseRef.current = "listening";
    setState({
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
    });
  }, [clearPlayback]);

  useEffect(() => teardown, [teardown]);

  const schedulePcmChunk = useCallback(
    (rawBytes: Uint8Array) => {
      const ctx = audioCtxRef.current;
      const gain = gainNodeRef.current;
      const seg = currentSegRef.current;
      if (!ctx || !gain || !seg || rawBytes.byteLength === 0) return;

      let aligned: Uint8Array;
      if (seg.carryByte !== null) {
        const total = 1 + rawBytes.byteLength;
        const even = total & ~1;
        aligned = new Uint8Array(even);
        if (even > 0) {
          aligned[0] = seg.carryByte;
          aligned.set(rawBytes.subarray(0, even - 1), 1);
        }
        seg.carryByte = total & 1 ? rawBytes[rawBytes.byteLength - 1]! : null;
      } else {
        const even = rawBytes.byteLength & ~1;
        aligned = rawBytes.subarray(0, even);
        seg.carryByte = rawBytes.byteLength & 1 ? rawBytes[rawBytes.byteLength - 1]! : null;
      }

      const samples = aligned.byteLength >> 1;
      if (samples === 0) return;

      const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
      const floats = new Float32Array(samples);
      for (let i = 0; i < samples; i++) {
        floats[i] = view.getInt16(i * 2, true) / 32768;
      }

      const buffer = ctx.createBuffer(1, samples, seg.sampleRate);
      buffer.copyToChannel(floats, 0);

      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(gain);

      const startAt = Math.max(ctx.currentTime + 0.015, playCursorRef.current);
      playCursorRef.current = startAt + buffer.duration;
      seg.nodes.add(node);
      seg.lastNode = node;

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

  const start = useCallback(
    async (target: VoiceCallTarget, override?: ModelOverride) => {
      teardown();

      if (!navigator.mediaDevices?.getUserMedia) {
        onErrorRef.current(new Error("このブラウザではマイク入力が利用できません（HTTPS または localhost で開いてください）"));
        return;
      }

      setState((cur) => ({
        ...cur,
        status: "connecting",
        target,
        sessionId: target.kind === "chat" ? target.sessionId : null,
        phase: "listening",
        phaseLabel: undefined,
        liveTranscript: "",
        elapsedSeconds: 0,
      }));

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
      } catch (err) {
        teardown();
        onErrorRef.current(new Error(`マイクへのアクセスが許可されませんでした: ${(err as Error).message}`));
        return;
      }
      mediaStreamRef.current = stream;

      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }

      const gain = ctx.createGain();
      gain.gain.value = 1;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      gain.connect(analyser);
      analyser.connect(ctx.destination);
      gainNodeRef.current = gain;
      analyserRef.current = analyser;
      playCursorRef.current = ctx.currentTime;

      const source = ctx.createMediaStreamSource(stream);
      const converter = new FloatTo24kPcm(ctx.sampleRate);
      const onSamples = (floats: Float32Array) => {
        if (micMutedRef.current) {
          micRmsRef.current = 0;
          return;
        }
        converter.push(floats, (pcmBytes, rms) => {
          micRmsRef.current = rms;
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(pcmBytes);
          }
        });
      };

      // AudioWorklet を優先し、使えない環境では ScriptProcessorNode にフォールバック
      let attachedWorklet = false;
      if (ctx.audioWorklet) {
        try {
          const blobUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: "application/javascript" }));
          try {
            await ctx.audioWorklet.addModule(blobUrl);
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
          const node = new AudioWorkletNode(ctx, "karakuri-mic");
          node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
            if (ev.data instanceof Float32Array) onSamples(ev.data);
          };
          source.connect(node);
          workletNodeRef.current = node;
          attachedWorklet = true;
        } catch {
          attachedWorklet = false;
        }
      }
      if (!attachedWorklet) {
        const sp = ctx.createScriptProcessor(2048, 1, 1);
        const silent = ctx.createGain();
        silent.gain.value = 0;
        sp.onaudioprocess = (ev) => {
          onSamples(ev.inputBuffer.getChannelData(0));
        };
        source.connect(sp);
        sp.connect(silent);
        silent.connect(ctx.destination);
        workletNodeRef.current = sp;
      }

      const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${wsProto}//${location.host}/v1/voice`);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        const startEvent: VoiceClientEvent = {
          type: "session.start",
          target,
          inputSampleRate: 24_000,
          ...(override ? { override } : {}),
        };
        ws.send(JSON.stringify(startEvent));
      };

      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          schedulePcmChunk(new Uint8Array(ev.data));
          return;
        }
        if (typeof ev.data !== "string") return;
        let msg: VoiceServerEvent;
        try {
          msg = JSON.parse(ev.data) as VoiceServerEvent;
        } catch {
          return;
        }

        switch (msg.type) {
          case "session.ready": {
            startedAtMsRef.current = Date.now();
            setState((cur) => ({
              ...cur,
              status: "active",
              sessionId: msg.sessionId,
              elapsedSeconds: 0,
            }));
            if (tickTimerRef.current) clearInterval(tickTimerRef.current);
            tickTimerRef.current = setInterval(() => {
              setState((cur) =>
                cur.status === "active"
                  ? { ...cur, elapsedSeconds: Math.floor((Date.now() - startedAtMsRef.current) / 1000) }
                  : cur,
              );
            }, 1000);
            break;
          }
          case "user.speech_started": {
            setState((cur) => ({ ...cur, userSpeaking: true }));
            break;
          }
          case "user.transcript": {
            if (transcriptClearTimerRef.current) {
              clearTimeout(transcriptClearTimerRef.current);
              transcriptClearTimerRef.current = null;
            }
            if (!msg.final) {
              setState((cur) => ({ ...cur, userSpeaking: true, liveTranscript: msg.text }));
            } else {
              if (!msg.text.trim()) {
                setState((cur) => ({ ...cur, userSpeaking: false, liveTranscript: "" }));
              } else {
                setState((cur) => ({ ...cur, userSpeaking: false, liveTranscript: msg.text }));
                // 確定メッセージが履歴に反映されるまでのわずかな隙間だけ残して消す
                transcriptClearTimerRef.current = setTimeout(() => {
                  setState((cur) => ({ ...cur, liveTranscript: "" }));
                }, 900);
              }
            }
            break;
          }
          case "agent.status": {
            phaseRef.current = msg.phase;
            setState((cur) => ({
              ...cur,
              phase: msg.phase,
              phaseLabel: msg.label,
              ...(msg.phase !== "listening" ? { userSpeaking: false } : {}),
            }));
            break;
          }
          case "tts.segment_start": {
            const seg: ActiveSegmentPlayback = {
              segmentId: msg.segmentId,
              sampleRate: msg.sampleRate,
              carryByte: null,
              firstScheduled: false,
              endedFromServer: false,
              lastNode: null,
              nodes: new Set(),
              timers: new Set(),
            };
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
            if (currentSegRef.current?.segmentId === msg.segmentId) {
              currentSegRef.current = null;
            }
            break;
          }
          case "tts.clear": {
            clearPlayback();
            break;
          }
          case "session.ended": {
            if (msg.reason === "error" && msg.message) {
              onErrorRef.current(new Error(msg.message));
            } else if (msg.reason === "farewell") {
              onToastRef.current?.("通話を終了しました");
            }
            teardown();
            break;
          }
          case "approval.prompt": {
            setState((cur) => ({ ...cur, approval: msg.approval }));
            break;
          }
          case "approval.closed": {
            setState((cur) => (cur.approval?.id === msg.approvalId ? { ...cur, approval: null } : cur));
            break;
          }
          case "error": {
            onErrorRef.current(new Error(msg.message));
            break;
          }
        }
      };

      ws.onerror = () => {
        if (wsRef.current === ws) {
          onErrorRef.current(new Error("音声通話サーバーとの接続に失敗しました"));
          teardown();
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          teardown();
        }
      };

      // アバターのリングアニメーション用の音量レベル計測ループ（約 20fps 更新）
      const timeDomain = new Uint8Array(analyser.fftSize);
      let lastUiUpdate = 0;
      let smoothed = 0;
      const loop = (now: number) => {
        rafRef.current = requestAnimationFrame(loop);
        let targetLevel = micRmsRef.current * 3.2;
        if (phaseRef.current === "speaking" && !speakerMutedRef.current) {
          analyser.getByteTimeDomainData(timeDomain);
          let sumSq = 0;
          for (let i = 0; i < timeDomain.length; i++) {
            const v = (timeDomain[i]! - 128) / 128;
            sumSq += v * v;
          }
          targetLevel = Math.sqrt(sumSq / timeDomain.length) * 3.5;
        }
        const clamped = Math.min(1, Math.max(0, targetLevel));
        smoothed = smoothed * 0.65 + clamped * 0.35;
        if (now - lastUiUpdate >= 50) {
          lastUiUpdate = now;
          setState((cur) => (Math.abs(cur.level - smoothed) > 0.015 ? { ...cur, level: smoothed } : cur));
        }
      };
      rafRef.current = requestAnimationFrame(loop);
    },
    [clearPlayback, schedulePcmChunk, sendWs, teardown],
  );

  const toggleMicMute = useCallback(() => {
    const next = !micMutedRef.current;
    micMutedRef.current = next;
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getAudioTracks()) {
        track.enabled = !next;
      }
    }
    sendWs({ type: "input.mute", muted: next });
    setState((cur) => ({ ...cur, micMuted: next, ...(next ? { userSpeaking: false } : {}) }));
  }, [sendWs]);

  const toggleSpeakerMute = useCallback(() => {
    const next = !speakerMutedRef.current;
    speakerMutedRef.current = next;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = next ? 0 : 1;
    }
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

  return {
    ...state,
    start,
    stop: teardown,
    toggleMicMute,
    toggleSpeakerMute,
    decideApproval,
    isForTarget,
  };
}
