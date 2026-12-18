import { busy, invalid } from "../domain/errors.js";
import type {
  AgentProfile,
  AgentVoiceConfig,
  ChatMessage,
  ModelOverride,
  VoiceClientEvent,
  VoiceServerEvent,
  VoiceSettings,
  VoiceStatus,
} from "../domain/types.js";
import type {
  Clock,
  IdGenerator,
  Logger,
  RealtimeTranscriptionSession,
  SpeechBackend,
  Stores,
  SynthesizedStream,
} from "../ports/index.js";
import type { ApprovalService } from "./approval-service.js";
import type { BotService } from "./bot-service.js";
import type { ChatService } from "./chat-service.js";
import type { EventHub } from "./event-hub.js";
import {
  applyIrodoriTurnState,
  createIrodoriTurnState,
  isIrodoriV5Probe,
  sanitizeIrodoriSpeechText,
  stripIrodoriTags,
  type IrodoriTurnState,
} from "./irodori-tags.js";
import type { QuestionService } from "./question-service.js";

const DEFAULT_SPEECH_URL = "http://127.0.0.1:8080";
const STOP_COMMAND_RE = /^(やめて|止めて|ストップ|キャンセル|黙って|静かにして|もういい|stop|cancel)[。！!？?\s]*$/i;

export interface VoiceSocketHandle {
  sendJson(event: VoiceServerEvent): void;
  sendBinary(pcm: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface VoiceConnectionSession {
  onClientEvent(event: VoiceClientEvent): void;
  onAudioChunk(pcm: Uint8Array): void;
  onClose(): void;
}

export interface VoiceSessionServiceDeps {
  stores: Stores;
  speech: SpeechBackend;
  bots: BotService;
  chat: ChatService;
  approvals: ApprovalService;
  questions: QuestionService;
  hub: EventHub;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
  /** 通話中の長期記憶の取り込み一時停止フック */
  setLongTermIngestPaused?: (paused: boolean) => void;
}

/** 48kHz → 24kHz など、出力 PCM の軽量ストリーミングリサンプラ */
class OutputPcmResampler {
  private carryByte: number | null = null;
  private prevSample: number | null = null;
  private pos = 0;

  constructor(
    readonly fromRate: number,
    readonly toRate: number,
  ) {}

  push(chunk: Uint8Array): Uint8Array {
    if (chunk.byteLength === 0) return new Uint8Array(0);
    let aligned: Uint8Array;
    if (this.carryByte !== null) {
      const total = 1 + chunk.byteLength;
      const even = total & ~1;
      aligned = new Uint8Array(even);
      if (even > 0) {
        aligned[0] = this.carryByte;
        aligned.set(chunk.subarray(0, even - 1), 1);
      }
      this.carryByte = total & 1 ? chunk[chunk.byteLength - 1]! : null;
    } else {
      const even = chunk.byteLength & ~1;
      aligned = chunk.subarray(0, even);
      this.carryByte = chunk.byteLength & 1 ? chunk[chunk.byteLength - 1]! : null;
    }

    const inSamples = aligned.byteLength >> 1;
    if (inSamples === 0) return new Uint8Array(0);
    if (this.fromRate === this.toRate) return new Uint8Array(aligned);

    const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
    const readIn = (i: number) => (i < 0 ? (this.prevSample ?? view.getInt16(0, true)) : view.getInt16(i * 2, true));
    if (this.prevSample === null) {
      this.prevSample = view.getInt16(0, true);
      this.pos = 0;
    }

    const step = this.fromRate / this.toRate;
    const maxOut = Math.ceil((inSamples - this.pos + 1) / step) + 2;
    const outBuf = new ArrayBuffer(Math.max(0, maxOut) * 2);
    const outView = new DataView(outBuf);
    let outCount = 0;

    while (this.pos <= inSamples - 1) {
      const i0 = Math.floor(this.pos);
      const frac = this.pos - i0;
      const s0 = readIn(i0);
      const s1 = i0 + 1 < inSamples ? readIn(i0 + 1) : s0;
      const v = Math.round(s0 + (s1 - s0) * frac);
      const clamped = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      outView.setInt16(outCount * 2, clamped, true);
      outCount++;
      this.pos += step;
    }

    this.prevSample = view.getInt16((inSamples - 1) * 2, true);
    this.pos -= inSamples;
    return new Uint8Array(outBuf, 0, outCount * 2);
  }
}

const CLOSING_SCOPED_TAG_RE = /^<\/(?:soft|whisper|slow|fast|forceful|emphasis|stress)>/i;
const PARTIAL_CLOSING_SCOPED_TAG_RE = /^<\/(?:s(?:o(?:f(?:t)?)?|l(?:o(?:w)?)?|t(?:r(?:e(?:s(?:s)?)?)?)?)?|w(?:h(?:i(?:s(?:p(?:e(?:r)?)?)?)?)?)?|f(?:a(?:s(?:t)?)?|o(?:r(?:c(?:e(?:f(?:u(?:l)?)?)?)?)?)?)?|e(?:m(?:p(?:h(?:a(?:s(?:i(?:s)?)?)?)?)?)?)?)?$/i;

/**
 * ストリーミング delta を自然な文単位に切り出すバッファ。
 * コードフェンスの途中・[[END_SESSION]] タグ・Irodori v5 タグ（[...] / <tag>...</tag>）の途中で分割しない。
 */
export class SpeechSentenceSplitter {
  private buf = "";

  push(delta: string): string[] {
    if (!delta) return [];
    this.buf += delta;
    const out: string[] = [];

    while (true) {
      // 未閉鎖のコードブロック中は閉じフェンスが来るか 600 文字超えるまで待つ
      const fences = (this.buf.match(/```/g) ?? []).length;
      if (fences % 2 === 1 && this.buf.length < 600) break;

      // 末尾に開きかけの [[END_SESSION]] がある場合は待つ
      const openEndTag = this.buf.lastIndexOf("[[");
      if (openEndTag >= 0 && this.buf.indexOf("]]", openEndTag) === -1 && this.buf.length - openEndTag < 20) {
        break;
      }

      const cut = this.findCutIndex(this.buf);
      if (cut < 0) break;
      const head = this.buf.slice(0, cut);
      this.buf = this.buf.slice(cut);
      if (head.trim()) out.push(head);
    }
    return out;
  }

  flush(): string[] {
    const rest = this.buf;
    this.buf = "";
    return rest.trim() ? [rest] : [];
  }

  reset(): void {
    this.buf = "";
  }

  private advancePastTrailingClosers(s: string, start: number): number | "wait" {
    let end = start;
    while (end < s.length && "」』）)】\"'".includes(s[end]!)) end++;
    while (end < s.length) {
      const rest = s.slice(end);
      const closeMatch = rest.match(CLOSING_SCOPED_TAG_RE);
      if (closeMatch) {
        end += closeMatch[0].length;
        continue;
      }
      if (rest.startsWith("<") && PARTIAL_CLOSING_SCOPED_TAG_RE.test(rest)) {
        return "wait";
      }
      break;
    }
    return end;
  }

  private hasSpokenContent(slice: string): boolean {
    return /[\p{L}\p{N}]/u.test(stripIrodoriTags(slice));
  }

  private findCutIndex(s: string): number {
    // 1. 明確な文末記号（。！？!? または改行）。[... ] や <...> の内部では切らない
    let inBracket = false;
    let inAngle = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if (inBracket) {
        if (ch === "]") inBracket = false;
        continue;
      }
      if (inAngle) {
        if (ch === ">") inAngle = false;
        continue;
      }
      if (ch === "[" && s[i + 1] !== "[") {
        inBracket = true;
        continue;
      }
      if (ch === "<") {
        inAngle = true;
        continue;
      }

      if (ch === "。" || ch === "！" || ch === "？") {
        const end = this.advancePastTrailingClosers(s, i + 1);
        if (end === "wait") return -1;
        if (end >= 4 && this.hasSpokenContent(s.slice(0, end))) return end;
      }
      if ((ch === "!" || ch === "?") && i >= 4) {
        const next = s[i + 1];
        if (next === undefined) {
          // 次の文字で連続記号（?! 等）かもしれないので、十分な長さがあるときだけ切る
          if (s.length >= 24 && this.hasSpokenContent(s.slice(0, i + 1))) return i + 1;
        } else if (next !== "!" && next !== "?") {
          const end = this.advancePastTrailingClosers(s, i + 1);
          if (end === "wait") return -1;
          if (this.hasSpokenContent(s.slice(0, end))) return end;
        }
      }
      if (ch === "\n" && i >= 2 && this.hasSpokenContent(s.slice(0, i + 1))) {
        return i + 1;
      }
    }

    // 2. 長い文は読点（、，,）で早めに切って初回発話遅延を下げる（タグ内は除外）
    if (s.length >= 52) {
      inBracket = false;
      inAngle = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i]!;
        if (inBracket) {
          if (ch === "]") inBracket = false;
          continue;
        }
        if (inAngle) {
          if (ch === ">") inAngle = false;
          continue;
        }
        if (ch === "[" && s[i + 1] !== "[") {
          inBracket = true;
          continue;
        }
        if (ch === "<") {
          inAngle = true;
          continue;
        }
        if (i >= 24 && (ch === "、" || ch === "，" || (ch === "," && s[i + 1] === " "))) {
          const end = this.advancePastTrailingClosers(s, i + 1);
          if (end === "wait") return -1;
          if (this.hasSpokenContent(s.slice(0, end))) return end;
        }
      }
    }

    // 3. 句読点なしで 140 文字を超えた場合の安全弁（タグの途中で切らない）
    if (s.length >= 140) {
      // 末尾に開きかけタグがあるときはもう少し待つ（上限 220 文字）
      const lastOpenB = s.lastIndexOf("[");
      const lastCloseB = s.lastIndexOf("]");
      const lastOpenA = s.lastIndexOf("<");
      const lastCloseA = s.lastIndexOf(">");
      if (((lastOpenB > lastCloseB) || (lastOpenA > lastCloseA)) && s.length < 220) {
        return -1;
      }
      const sp = s.lastIndexOf(" ", 140);
      return sp >= 60 ? sp + 1 : 140;
    }

    return -1;
  }
}

const END_SESSION_TAG_RE = /\[\[?\s*END_SESSION\s*\]?\]/gi;

/** 音声合成に渡す前に Markdown 記法・コードブロック・制御マーカーを整形する */
export function prepareSpeechText(
  raw: string,
  opts?: { preserveIrodoriV5Tags?: boolean; irodoriState?: IrodoriTurnState },
): { speakText: string; displayText: string; endSession: boolean } {
  END_SESSION_TAG_RE.lastIndex = 0;
  const endSession = END_SESSION_TAG_RE.test(raw);
  let text = raw.replace(END_SESSION_TAG_RE, "");

  // フェンス付きコードブロックは読み上げず除去
  text = text.replace(/```[\s\S]*?```/g, " ");
  // インラインコードは中身だけ残す
  text = text.replace(/`([^`]+)`/g, "$1");
  // Markdown 画像・リンク
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  // 生 URL を除去
  text = text.replace(/https?:\/\/\S+/g, "");
  // 見出し・箇条書き・強調記号
  text = text.replace(/^\s*#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/(\*\*|__|~~)/g, "");
  text = text.replace(/\s+/g, " ").trim();

  // 状態更新は実発話テキストが空のセグメント（例: 末尾の </soft> のみ）でも反映する
  const statefulText =
    opts?.preserveIrodoriV5Tags && opts.irodoriState ? applyIrodoriTurnState(text, opts.irodoriState) : null;

  const displayText = stripIrodoriTags(text);
  // 記号やタグしか残っていなければ発話しない
  if (!/[\p{L}\p{N}]/u.test(displayText)) {
    return { speakText: "", displayText: "", endSession };
  }
  const speakText = opts?.preserveIrodoriV5Tags
    ? (statefulText ?? sanitizeIrodoriSpeechText(text))
    : displayText;
  return { speakText, displayText, endSession };
}

function mergeTtsConfig(globalTts: VoiceSettings["tts"], agentVoice?: AgentVoiceConfig): VoiceSettings["tts"] {
  if (!agentVoice) return globalTts;
  return {
    voice: agentVoice.voice?.trim() || globalTts.voice,
    voiceCaption: agentVoice.voiceCaption?.trim() || globalTts.voiceCaption,
    instructions: agentVoice.instructions?.trim() || globalTts.instructions,
    speed: agentVoice.speed ?? globalTts.speed,
  };
}

export class VoiceSessionService {
  private activeSessionId: string | null = null;
  private probeCache: { baseUrl: string; connected: boolean; irodoriV5: boolean; at: number } | null = null;

  constructor(private readonly d: VoiceSessionServiceDeps) {}

  private recordProbe(baseUrl: string, probe: { connected: boolean; models?: VoiceStatus["models"]; capabilities: VoiceStatus["capabilities"] }): boolean {
    const irodoriV5 = isIrodoriV5Probe(probe);
    this.probeCache = {
      baseUrl: baseUrl.trim().replace(/\/+$/, ""),
      connected: probe.connected,
      irodoriV5,
      at: this.d.clock.now().getTime(),
    };
    return irodoriV5;
  }

  /**
   * 現在の音声設定が有効かつ選択中の TTS モデルが Irodori-TTS v5 かどうかを返す。
   * 通常チャットを待たせないよう直近の probe 結果をキャッシュし、未接続時も短時間で返す。
   */
  async isIrodoriV5Active(): Promise<boolean> {
    const settings = await this.d.stores.settings.get();
    if (!settings.voice?.enabled) return false;
    const baseUrl = ((settings.voice.baseUrl ?? DEFAULT_SPEECH_URL).trim() || DEFAULT_SPEECH_URL).replace(/\/+$/, "");
    const now = this.d.clock.now().getTime();
    const hit = this.probeCache;
    if (hit && hit.baseUrl === baseUrl && now - hit.at < (hit.connected ? 30_000 : 15_000)) {
      return hit.irodoriV5;
    }
    try {
      const probe = await this.d.speech.probe(baseUrl, AbortSignal.timeout(500));
      return this.recordProbe(baseUrl, probe);
    } catch {
      this.probeCache = { baseUrl, connected: false, irodoriV5: false, at: now };
      return false;
    }
  }

  hasActiveSession(): boolean {
    return this.activeSessionId !== null;
  }

  async status(baseUrlOverride?: string): Promise<VoiceStatus> {
    const settings = await this.d.stores.settings.get();
    const voice = settings.voice;
    const baseUrl = (baseUrlOverride ?? voice?.baseUrl ?? DEFAULT_SPEECH_URL).trim() || DEFAULT_SPEECH_URL;
    const probe = await this.d.speech.probe(baseUrl);
    if (!baseUrlOverride) {
      this.recordProbe(baseUrl, probe);
    }
    return {
      enabled: Boolean(voice?.enabled),
      connected: probe.connected,
      kind: "speech.cpp",
      baseUrl,
      ...(probe.models ? { models: probe.models } : {}),
      voices: probe.voices,
      capabilities: probe.capabilities,
      ...(probe.error ? { error: probe.error } : {}),
    };
  }

  async seedLocalIfUnconfigured(defaultUrl = DEFAULT_SPEECH_URL): Promise<void> {
    const settings = await this.d.stores.settings.get();
    if (settings.seededVoice || settings.voice) return;
    const probe = await this.d.speech.probe(defaultUrl);
    this.recordProbe(defaultUrl, probe);
    if (!probe.connected || !probe.models?.tts || !probe.models?.asr) {
      this.d.logger.debug("local speech.cpp not auto-seeded", {
        baseUrl: defaultUrl,
        connected: probe.connected,
        hasTts: Boolean(probe.models?.tts),
        hasAsr: Boolean(probe.models?.asr),
      });
      return;
    }
    const voice: VoiceSettings = {
      enabled: true,
      kind: "speech.cpp",
      baseUrl: defaultUrl,
      asr: {
        silenceDurationMs: 500,
        threshold: 0.5,
        autoBotKeywords: true,
      },
      tts: {
        voice: probe.voices[0] ?? "none",
        speed: 1,
      },
    };
    await this.d.stores.settings.update({ seededVoice: true, voice });
    this.d.logger.info("local speech.cpp を自動登録しました", {
      baseUrl: defaultUrl,
      tts: probe.models.tts.id,
      asr: probe.models.asr.id,
      vad: probe.models.vad?.id,
    });
  }

  /** 設定画面や Bot 設定画面での「試しに聴く」単発音声合成 */
  async synthesizePreview(req: {
    text: string;
    agentId?: string;
    ttsOverride?: Partial<VoiceSettings["tts"]>;
    baseUrlOverride?: string;
    responseFormat?: "wav" | "pcm";
    signal?: AbortSignal;
  }): Promise<SynthesizedStream> {
    const text = req.text.trim();
    if (!text) throw invalid("読み上げるテキストが空です");
    const settings = await this.d.stores.settings.get();
    const baseUrl = (req.baseUrlOverride ?? settings.voice?.baseUrl ?? DEFAULT_SPEECH_URL).trim();
    const baseTts: VoiceSettings["tts"] = settings.voice?.tts ?? { voice: "none", speed: 1 };
    const agent = req.agentId ? await this.d.stores.agents.get(req.agentId) : null;
    const merged = mergeTtsConfig(baseTts, agent?.voice);
    const finalTts: VoiceSettings["tts"] = {
      voice: req.ttsOverride?.voice?.trim() || merged.voice || "none",
      voiceCaption:
        req.ttsOverride?.voiceCaption !== undefined
          ? req.ttsOverride.voiceCaption.trim() || undefined
          : merged.voiceCaption,
      instructions:
        req.ttsOverride?.instructions !== undefined
          ? req.ttsOverride.instructions.trim() || undefined
          : merged.instructions,
      speed: req.ttsOverride?.speed ?? merged.speed,
    };
    return this.d.speech.synthesize({
      baseUrl,
      text,
      tts: finalTts,
      responseFormat: req.responseFormat ?? "wav",
      signal: req.signal,
    });
  }

  /** WebSocket /v1/voice の 1 接続を処理する */
  createConnection(socket: VoiceSocketHandle): VoiceConnectionSession {
    if (this.activeSessionId !== null) {
      throw busy("別の音声通話セッションが進行中です");
    }

    const connId = this.d.ids.next("vcs");
    this.activeSessionId = connId;

    let closed = false;
    let started = false;
    let starting = false;
    let muted = false;
    let inputSampleRate: 16000 | 24000 = 24_000;
    let preferredOutputRate: 24000 | 48000 | undefined;
    let targetKind: "bot" | "chat" = "bot";
    let targetBotId: string | undefined;
    let sessionId = "";
    let agentId = "";
    let agentProfile: AgentProfile | undefined;
    let voiceSettings: VoiceSettings | undefined;
    let override: ModelOverride | undefined;
    let handsFree = false;
    let startedAt: Date | null = null;
    let markerWritten = false;

    let transcription: RealtimeTranscriptionSession | null = null;
    const hubAbort = new AbortController();

    // 実行・読み上げ状態
    let currentRunId: string | null = null;
    /** バージインで読み上げを止めた時点の runId（その実行の発話中に割り込んだかの判定に使う） */
    let interruptedSpeakingRunId: string | null = null;
    /** 現在の実行で 1 文でも TTS を開始したか（思考・ツール中か発話開始後かの区別） */
    let currentRunStartedSpeaking = false;
    let sawEndSession = false;

    let irodoriV5Active = false;
    let irodoriState = createIrodoriTurnState();

    const splitter = new SpeechSentenceSplitter();
    const ttsQueue: Array<{ speakText: string; displayText: string; runId?: string }> = [];
    let ttsRunning = false;
    let ttsAbort: AbortController | null = null;
    let nextSegmentId = 1;
    const pendingPlaybackSegments = new Set<number>();
    let estimatedPlaybackEndsAtMs = 0;
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;
    let farewellTimer: ReturnType<typeof setTimeout> | null = null;
    let silenceTimeoutMs = 0;

    // session.start 完了前に届いた初期音声フレームを一時保持（最大 64 チャンク）
    const earlyAudioQueue: Uint8Array[] = [];

    const sendSafe = (ev: VoiceServerEvent) => {
      if (closed) return;
      try {
        socket.sendJson(ev);
      } catch (e) {
        this.d.logger.warn("voice ws sendJson failed", { error: String(e) });
      }
    };

    const sendBinarySafe = (pcm: Uint8Array) => {
      if (closed) return;
      try {
        socket.sendBinary(pcm);
      } catch (e) {
        this.d.logger.warn("voice ws sendBinary failed", { error: String(e) });
      }
    };

    const resetSilenceTimer = () => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
      if (silenceTimeoutMs <= 0 || closed) return;
      silenceTimer = setTimeout(() => {
        if (closed) return;
        // AI が実行中・発話中なら延長する
        if (currentRunId !== null || isAiSpeaking()) {
          resetSilenceTimer();
          return;
        }
        endSession("silence_timeout");
      }, silenceTimeoutMs);
    };

    const isAiSpeaking = () =>
      ttsRunning ||
      ttsQueue.length > 0 ||
      pendingPlaybackSegments.size > 0 ||
      this.d.clock.now().getTime() < estimatedPlaybackEndsAtMs;

    const emitStatus = (
      phase: "listening" | "thinking" | "tool" | "speaking" | "waiting_approval",
      label?: string,
      runId?: string,
    ) => {
      sendSafe({
        type: "agent.status",
        phase,
        ...(label ? { label } : {}),
        ...(runId ? { runId } : {}),
      });
    };

    const clearTts = (reason: "barge_in" | "interrupt" | "abort") => {
      ttsQueue.length = 0;
      splitter.reset();
      irodoriState = createIrodoriTurnState();
      pendingPlaybackSegments.clear();
      estimatedPlaybackEndsAtMs = 0;
      sawEndSession = false;
      if (farewellTimer) {
        clearTimeout(farewellTimer);
        farewellTimer = null;
      }
      if (ttsAbort) {
        ttsAbort.abort();
        ttsAbort = null;
      }
      sendSafe({ type: "tts.clear", reason });
    };

    const enqueueSpeech = (text: string, runId?: string) => {
      const prepared = prepareSpeechText(text, {
        preserveIrodoriV5Tags: irodoriV5Active,
        irodoriState: irodoriV5Active ? irodoriState : undefined,
      });
      if (prepared.endSession) sawEndSession = true;
      if (prepared.speakText) {
        ttsQueue.push({ speakText: prepared.speakText, displayText: prepared.displayText, runId });
        void pumpTts();
      } else if (prepared.endSession && !ttsRunning && ttsQueue.length === 0) {
        endSessionLater();
      }
    };

    const endSessionLater = () => {
      if (farewellTimer) return;
      const waitMs = Math.max(0, estimatedPlaybackEndsAtMs - this.d.clock.now().getTime()) + 150;
      farewellTimer = setTimeout(() => {
        farewellTimer = null;
        if (!closed) endSession("farewell");
      }, Math.min(waitMs, 10_000));
    };

    const pumpTts = async () => {
      if (ttsRunning || closed || !voiceSettings) return;
      ttsRunning = true;
      try {
        while (ttsQueue.length > 0 && !closed) {
          const item = ttsQueue.shift()!;
          const segId = nextSegmentId++;
          const ac = new AbortController();
          ttsAbort = ac;

          if (item.runId && item.runId === currentRunId) {
            currentRunStartedSpeaking = true;
          }

          // 最新のエージェント設定（通話中の声設定変更にも対応）
          const latestAgent = agentId ? ((await this.d.stores.agents.get(agentId)) ?? agentProfile) : agentProfile;
          const ttsCfg = mergeTtsConfig(voiceSettings.tts, latestAgent?.voice);

          try {
            const stream = await this.d.speech.synthesize({
              baseUrl: voiceSettings.baseUrl,
              text: item.speakText,
              tts: ttsCfg,
              responseFormat: "pcm",
              signal: ac.signal,
            });
            if (ac.signal.aborted || closed) continue;

            const outRate =
              preferredOutputRate && preferredOutputRate < stream.sampleRate
                ? preferredOutputRate
                : stream.sampleRate;
            const resampler =
              outRate !== stream.sampleRate ? new OutputPcmResampler(stream.sampleRate, outRate) : null;

            pendingPlaybackSegments.add(segId);
            emitStatus("speaking", undefined, item.runId);
            sendSafe({
              type: "tts.segment_start",
              segmentId: segId,
              text: item.displayText,
              sampleRate: outRate,
            });

            let totalSamples = 0;
            for await (const chunk of stream.chunks) {
              if (ac.signal.aborted || closed) break;
              const pcm = resampler ? resampler.push(chunk) : chunk;
              if (pcm.byteLength === 0) continue;
              totalSamples += pcm.byteLength >> 1;
              sendBinarySafe(pcm);
            }

            if (!ac.signal.aborted && !closed) {
              const nowMs = this.d.clock.now().getTime();
              const durationMs = outRate > 0 ? Math.round((totalSamples / outRate) * 1000) : 0;
              estimatedPlaybackEndsAtMs = Math.max(nowMs, estimatedPlaybackEndsAtMs) + durationMs;
              sendSafe({
                type: "tts.segment_end",
                segmentId: segId,
                samples: totalSamples,
              });
            } else {
              pendingPlaybackSegments.delete(segId);
            }
          } catch (err) {
            pendingPlaybackSegments.delete(segId);
            if (!ac.signal.aborted && !closed) {
              this.d.logger.warn("voice TTS segment failed", {
                segmentId: segId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            if (ttsAbort === ac) ttsAbort = null;
          }
        }
      } finally {
        ttsRunning = false;
        if (!closed) {
          if (sawEndSession && ttsQueue.length === 0) {
            endSessionLater();
          } else if (currentRunId === null && pendingPlaybackSegments.size === 0) {
            emitStatus("listening");
          }
        }
      }
    };

    const abortTargetRun = async () => {
      try {
        if (targetKind === "bot" && targetBotId) {
          await this.d.bots.abort(targetBotId);
        } else if (sessionId) {
          await this.d.chat.abort(sessionId);
        }
      } catch (e) {
        this.d.logger.warn("voice abort run failed", { error: String(e) });
      }
    };

    const draftTarget = (text: string) => {
      if (!text.trim()) return;
      if (targetKind === "bot" && targetBotId) {
        void this.d.bots.draft(targetBotId, text).catch(() => {});
      } else if (sessionId) {
        void this.d.chat.draft(sessionId, text).catch(() => {});
      }
    };

    const sendUserUtterance = async (text: string) => {
      if (closed) return;
      try {
        if (targetKind === "bot" && targetBotId) {
          await this.d.bots.send(targetBotId, { text }, { override, voice: true });
        } else if (sessionId) {
          // 思考中・ツール実行中の言い足しは steer で差し込む
          if (currentRunId !== null && !currentRunStartedSpeaking) {
            const steered = await this.d.chat.steer(sessionId, { text }, { voice: true });
            if (steered) return;
            await this.d.chat.abort(sessionId);
          }
          await this.d.chat.send(sessionId, { text }, { voice: true });
        }
      } catch (err) {
        sendSafe({
          type: "error",
          code: "send_failed",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    };

    const handleFinalTranscript = async (rawText: string) => {
      resetSilenceTimer();
      const text = rawText.trim();
      if (!text) {
        // 咳払い・物音などの空文字は無視し、仮吹き出しだけ消す
        sendSafe({ type: "user.transcript", text: "", final: true });
        return;
      }

      sendSafe({ type: "user.transcript", text, final: true });

      // 明示的な停止ワード（「ストップ」「やめて」等）で AI が動作中／発話中なら止めるだけにする
      if (
        STOP_COMMAND_RE.test(text) &&
        (currentRunId !== null || interruptedSpeakingRunId !== null || isAiSpeaking())
      ) {
        interruptedSpeakingRunId = null;
        clearTts("abort");
        await abortTargetRun();
        emitStatus("listening");
        return;
      }

      // まだ発話中なら TTS をクリア
      if (isAiSpeaking()) {
        interruptedSpeakingRunId = currentRunId;
        clearTts("barge_in");
      }

      // すでに回答を読み上げ始めていた実行への割り込みなら、残りの生成を止めて新しいターンにする
      if (
        (interruptedSpeakingRunId !== null && interruptedSpeakingRunId === currentRunId) ||
        (currentRunId !== null && currentRunStartedSpeaking)
      ) {
        interruptedSpeakingRunId = null;
        await abortTargetRun();
      } else {
        interruptedSpeakingRunId = null;
      }

      await sendUserUtterance(text);
    };

    const startHubListener = () => {
      void (async () => {
        for await (const ev of this.d.hub.subscribe(hubAbort.signal)) {
          if (closed) break;
          if (!("sessionId" in ev)) {
            if (ev.event.type === "session.deleted" && ev.event.sessionId === sessionId) {
              endSession("user");
            }
            continue;
          }
          if (ev.sessionId !== sessionId) continue;
          const re = ev.event;

          switch (re.type) {
            case "run.started": {
              currentRunId = re.runId;
              currentRunStartedSpeaking = false;
              interruptedSpeakingRunId = null;
              sawEndSession = false;
              splitter.reset();
              irodoriState = createIrodoriTurnState();
              emitStatus("thinking", undefined, re.runId);
              break;
            }
            case "thinking.delta": {
              if (!currentRunStartedSpeaking) {
                emitStatus("thinking", undefined, re.runId);
              }
              break;
            }
            case "tool.started": {
              emitStatus("tool", re.name, re.runId);
              break;
            }
            case "text.delta": {
              // すでにこの実行の読み上げをバージインで中断していたら残りの delta は読まない
              if (interruptedSpeakingRunId && interruptedSpeakingRunId === re.runId) break;
              const sentences = splitter.push(re.delta);
              for (const s of sentences) enqueueSpeech(s, re.runId);
              break;
            }
            case "approval.requested": {
              if (handsFree) {
                void this.d.approvals
                  .decide(re.approval.id, "deny", {
                    note: "音声通話（ハンズフリー）中のため、承認が必要な操作をスキップしました",
                  })
                  .catch((e) => this.d.logger.warn("handsFree auto-deny failed", { error: String(e) }));
              } else {
                emitStatus("waiting_approval", re.approval.tool, re.runId);
                enqueueSpeech("画面で確認を待っています。", re.runId);
              }
              break;
            }
            case "question.asked": {
              if (handsFree) {
                try {
                  this.d.questions.answer(re.question.id, { action: "decline" });
                } catch (e) {
                  this.d.logger.warn("handsFree auto-decline question failed", { error: String(e) });
                }
              } else {
                emitStatus("waiting_approval", re.question.from, re.runId);
                enqueueSpeech("画面で入力を待っています。", re.runId);
              }
              break;
            }
            case "message.completed": {
              if (!interruptedSpeakingRunId || interruptedSpeakingRunId !== re.runId) {
                for (const rest of splitter.flush()) enqueueSpeech(rest, re.runId);
              } else {
                splitter.reset();
              }
              irodoriState = createIrodoriTurnState();
              break;
            }
            case "run.completed":
            case "run.failed": {
              if (!interruptedSpeakingRunId || interruptedSpeakingRunId !== re.runId) {
                for (const rest of splitter.flush()) enqueueSpeech(rest, re.runId);
              } else {
                splitter.reset();
              }
              if (currentRunId === re.runId) {
                currentRunId = null;
                currentRunStartedSpeaking = false;
              }
              if (interruptedSpeakingRunId === re.runId) {
                interruptedSpeakingRunId = null;
              }
              resetSilenceTimer();
              if (sawEndSession && !ttsRunning && ttsQueue.length === 0) {
                endSessionLater();
              } else if (!isAiSpeaking()) {
                emitStatus("listening");
              }
              break;
            }
          }
        }
      })().catch((e) => {
        if (!closed) this.d.logger.warn("voice hub listener stopped", { error: String(e) });
      });
    };

    const appendCallMarker = async (
      call: { event: "started" } | { event: "ended"; durationSeconds: number },
    ) => {
      if (!sessionId || !agentId) return;
      const existing = await this.d.stores.sessions.get(sessionId);
      if (!existing) return;
      const marker: ChatMessage = {
        id: this.d.ids.next("msg"),
        sessionId,
        role: "assistant",
        parts: [],
        meta: { call },
        createdAt: this.d.clock.now().toISOString(),
      };
      await this.d.stores.messages.append([marker]);
      this.d.hub.publish({ agentId, event: { type: "call.marker", sessionId, message: marker } });
    };

    const cleanup = (notifyReason?: "user" | "farewell" | "silence_timeout" | "error", message?: string) => {
      if (closed) return;
      if (notifyReason) {
        sendSafe({
          type: "session.ended",
          reason: notifyReason,
          ...(message ? { message } : {}),
        });
      }
      closed = true;
      if (this.activeSessionId === connId) {
        this.activeSessionId = null;
      }
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
      if (farewellTimer) {
        clearTimeout(farewellTimer);
        farewellTimer = null;
      }
      hubAbort.abort();
      ttsQueue.length = 0;
      if (ttsAbort) {
        ttsAbort.abort();
        ttsAbort = null;
      }
      if (transcription) {
        transcription.close();
        transcription = null;
      }

      if (started) {
        if (targetKind === "bot" && targetBotId) {
          this.d.bots.setCallActive(targetBotId, false);
        }
        this.d.setLongTermIngestPaused?.(false);

        if (markerWritten && startedAt) {
          const durationSeconds = Math.max(
            0,
            Math.round((this.d.clock.now().getTime() - startedAt.getTime()) / 1000),
          );
          void appendCallMarker({ event: "ended", durationSeconds }).catch((e) =>
            this.d.logger.warn("voice end marker failed", { error: String(e) }),
          );
        }
      }

      try {
        socket.close(1000, "ended");
      } catch {
        // ignore
      }
    };

    const endSession = (reason: "user" | "farewell" | "silence_timeout" | "error", message?: string) => {
      cleanup(reason, message);
    };

    const handleSessionStart = async (ev: Extract<VoiceClientEvent, { type: "session.start" }>) => {
      if (started || starting) return;
      starting = true;
      try {
        const settings = await this.d.stores.settings.get();
        if (!settings.voice?.enabled) {
          throw new Error("音声対話モードが無効になっています。設定の「音声」から有効にしてください");
        }
        voiceSettings = settings.voice;
        inputSampleRate = ev.inputSampleRate === 16_000 ? 16_000 : 24_000;
        preferredOutputRate = ev.preferredOutputSampleRate;
        override = ev.override;
        handsFree = Boolean(ev.handsFree);
        silenceTimeoutMs =
          typeof ev.silenceTimeoutSeconds === "number" && ev.silenceTimeoutSeconds > 0
            ? Math.round(ev.silenceTimeoutSeconds * 1000)
            : 0;

        if (ev.target.kind === "bot") {
          targetKind = "bot";
          targetBotId = ev.target.botId;
          const bot = await this.d.bots.getBot(ev.target.botId);
          const chat = await this.d.bots.getChat(ev.target.botId);
          agentProfile = bot;
          agentId = bot.id;
          sessionId = chat.id;
          currentRunId = chat.activeRunId;
        } else {
          targetKind = "chat";
          const session = ev.target.sessionId
            ? await this.d.chat.getSession(ev.target.sessionId)
            : await this.d.chat.createSession({ override: ev.override });
          const agent = await this.d.stores.agents.get(session.agentId);
          if (!agent) throw new Error("チャット用エージェントが見つかりません");
          agentProfile = agent;
          agentId = agent.id;
          sessionId = session.id;
          currentRunId = this.d.chat.activeRun(session.id)?.runId ?? null;
        }

        // カスタム語彙（登録済み Bot 名 + 追加語彙）
        const keywords: string[] = [];
        if (voiceSettings.asr.autoBotKeywords !== false) {
          const bots = await this.d.bots.listBots();
          for (const b of bots) {
            if (b.name.trim()) keywords.push(b.name.trim());
          }
        }
        if (voiceSettings.asr.customKeywords?.length) {
          keywords.push(...voiceSettings.asr.customKeywords);
        }

        const probe = await this.d.speech.probe(voiceSettings.baseUrl);
        irodoriV5Active = this.recordProbe(voiceSettings.baseUrl, probe);
        if (!probe.connected) {
          throw new Error(probe.error || `speech.cpp (${voiceSettings.baseUrl}) に接続できません`);
        }
        if (!probe.models?.asr || !probe.models?.tts) {
          throw new Error("speech.cpp に音声認識（ASR）と音声合成（TTS）の両方のモデルを読み込んでください");
        }

        const nativeTtsRate = probe.models.tts.sampleRate ?? 48_000;
        const outputSampleRate =
          preferredOutputRate && preferredOutputRate < nativeTtsRate ? preferredOutputRate : nativeTtsRate;

        const rt = await this.d.speech.openTranscription(
          {
            baseUrl: voiceSettings.baseUrl,
            asr: voiceSettings.asr,
            keywords,
          },
          {
            onSpeechStarted: () => {
              if (closed) return;
              resetSilenceTimer();
              sendSafe({ type: "user.speech_started" });
              if (isAiSpeaking()) {
                interruptedSpeakingRunId = currentRunId;
                clearTts("barge_in");
                emitStatus("listening");
              }
            },
            onTranscript: (text, final) => {
              if (closed) return;
              if (!final) {
                resetSilenceTimer();
                sendSafe({ type: "user.transcript", text, final: false });
                draftTarget(text);
                return;
              }
              void handleFinalTranscript(text);
            },
            onError: (err) => {
              if (closed) return;
              this.d.logger.warn("voice transcription error", { error: err.message });
              sendSafe({ type: "error", code: "asr_error", message: err.message });
            },
          },
        );

        if (closed) {
          rt.close();
          return;
        }

        transcription = rt;
        started = true;
        startedAt = this.d.clock.now();

        // 通話中は裏記憶整理と長期記憶の LLM 取り込みを一時停止（KV キャッシュと GPU 競合を守る）
        if (targetKind === "bot" && targetBotId) {
          this.d.bots.setCallActive(targetBotId, true);
        }
        this.d.setLongTermIngestPaused?.(true);

        await appendCallMarker({ event: "started" });
        markerWritten = true;

        startHubListener();
        resetSilenceTimer();

        sendSafe({
          type: "session.ready",
          sessionId,
          agentId,
          agentName: agentProfile.name,
          inputSampleRate,
          outputSampleRate,
        });
        emitStatus(currentRunId ? "thinking" : "listening", undefined, currentRunId ?? undefined);

        // session.start 完了前に届いていた初期音声フレームを流し込む
        if (!muted && earlyAudioQueue.length > 0) {
          for (const chunk of earlyAudioQueue.splice(0)) {
            transcription.appendAudio(chunk, inputSampleRate);
          }
        } else {
          earlyAudioQueue.length = 0;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendSafe({ type: "error", code: "start_failed", message });
        endSession("error", message);
      } finally {
        starting = false;
      }
    };

    return {
      onClientEvent(ev: VoiceClientEvent): void {
        if (closed) return;
        switch (ev.type) {
          case "session.start":
            void handleSessionStart(ev);
            break;
          case "tts.played":
            resetSilenceTimer();
            break;
          case "tts.playback_finished":
            pendingPlaybackSegments.delete(ev.segmentId);
            resetSilenceTimer();
            if (!ttsRunning && ttsQueue.length === 0 && currentRunId === null && pendingPlaybackSegments.size === 0) {
              if (sawEndSession) {
                endSession("farewell");
              } else {
                emitStatus("listening");
              }
            }
            break;
          case "input.mute":
            muted = Boolean(ev.muted);
            if (muted) transcription?.clear();
            break;
          case "input.interrupt":
            interruptedSpeakingRunId = null;
            clearTts("interrupt");
            void abortTargetRun();
            emitStatus("listening");
            break;
          case "session.stop":
            endSession("user");
            break;
        }
      },
      onAudioChunk(pcm: Uint8Array): void {
        if (closed || muted || pcm.byteLength === 0) return;
        if (!started) {
          if (starting && earlyAudioQueue.length < 64) {
            earlyAudioQueue.push(new Uint8Array(pcm));
          }
          return;
        }
        transcription?.appendAudio(pcm, inputSampleRate);
      },
      onClose(): void {
        cleanup();
      },
    };
  }
}
