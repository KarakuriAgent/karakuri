import { busy, invalid } from "../domain/errors.js";
import type {
  AgentProfile,
  AgentVoiceConfig,
  ChatMessage,
  ModelOverride,
  ToolApproval,
  VoiceApprovalPrompt,
  VoiceClientEvent,
  VoiceServerEvent,
  VoiceSettings,
  VoiceGuideKind,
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
    // 1. 明確な文末記号（。！？!? または改行）。Irodori のタグの中では切らない
    for (let i = 0; i < s.length; i++) {
      const tag = tagEndAt(s, i);
      if (tag !== null) {
        i = tag - 1;
        continue;
      }
      const ch = s[i]!;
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

    // 末尾の書きかけのタグ（`[gentle, br` や `</sof`）。この中では切らない
    const partialStart = s.length - (PARTIAL_TAG_AT_END_RE.exec(s)?.[0].length ?? 0);

    // 2. 長い文は読点（、，,）で早めに切って初回発話遅延を下げる（タグ内は除外）
    if (s.length >= 52) {
      for (let i = 0; i < partialStart; i++) {
        const tag = tagEndAt(s, i);
        if (tag !== null) {
          i = tag - 1;
          continue;
        }
        const ch = s[i]!;
        if (i >= 24 && (ch === "、" || ch === "，" || (ch === "," && s[i + 1] === " "))) {
          const end = this.advancePastTrailingClosers(s, i + 1);
          if (end === "wait") return -1;
          if (this.hasSpokenContent(s.slice(0, end))) return end;
        }
      }
    }

    // 3. 句読点なしで 140 文字を超えた場合の安全弁（タグの途中で切らない）
    if (s.length >= 140) {
      const sp = s.lastIndexOf(" ", 140);
      let cut = sp >= 60 ? sp + 1 : 140;
      for (let i = 0; i < cut; i++) {
        const tag = tagEndAt(s, i);
        if (tag === null) continue;
        if (tag > cut) {
          cut = i;
          break;
        }
        i = tag - 1;
      }
      if (cut > partialStart) cut = partialStart;
      // 書きかけのタグが長く続くときはもう少し待つ（上限 220 文字）
      if (cut <= 0) return s.length < 220 ? -1 : 140;
      return cut;
    }

    return -1;
  }
}

/** Irodori のタグ（`[...]` と 7 種のスコープタグ）として読める部分。素の `<` や `[` は文字として扱う */
const TAG_AT_RE = /\[[a-zA-Z][a-zA-Z0-9 ,'-]{0,80}\]|<\/?(?:soft|whisper|slow|fast|forceful|emphasis|stress)>/iy;
const PARTIAL_TAG_AT_END_RE = /(?:\[[a-zA-Z][a-zA-Z0-9 ,'-]{0,80}|<\/?[a-zA-Z]{0,9})$/;

/** s[i] からタグが始まっていれば、その終わりの位置 */
function tagEndAt(s: string, i: number): number | null {
  const ch = s[i];
  if (ch !== "[" && ch !== "<") return null;
  TAG_AT_RE.lastIndex = i;
  const m = TAG_AT_RE.exec(s);
  return m ? i + m[0].length : null;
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

  // Irodori 以外では、モデルが書く形（英小文字で始まる）のタグだけを消し、`[OK]` などは読む
  const displayText = stripIrodoriTags(text, { lowercaseOnly: !opts?.preserveIrodoriV5Tags });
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

/** 通話中の承認に答えがないまま、これだけ過ぎたら見送る */
export const VOICE_APPROVAL_TIMEOUT_MS = 2 * 60_000;

const APPROVE_WORDS = new Set(["承認", "しょうにん", "はい", "yes", "ok", "okay", "イエス", "オッケー", "オーケー", "おっけー", "おーけー"]);
const DENY_WORDS = new Set(["拒否", "きょひ", "いいえ", "no", "ノー", "だめ", "ダメ", "駄目", "キャンセル"]);

/**
 * 通話中の承認への声の答え。発言全体が決まった言葉（と「します」などの言い終わり）のときだけ答えとみなす。
 * 「はい、それで…」のような普通の相づちや文の一部では決めない。モデルには解釈させない
 */
export function voiceApprovalAnswer(text: string): "approve" | "deny" | undefined {
  const t = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "")
    .replace(/(でお願いします|お願いします|します|して|する|です)$/u, "");
  if (APPROVE_WORDS.has(t)) return "approve";
  if (DENY_WORDS.has(t)) return "deny";
  return undefined;
}

/** 読み上げ・画面に出す、承認の目的や中身（長いものは切る） */
export function voiceApprovalDetail(approval: Pick<ToolApproval, "args" | "reasons" | "summary">): string | undefined {
  const args = approval.args && typeof approval.args === "object" ? (approval.args as Record<string, unknown>) : {};
  const pick = ["purpose", "command", "url", "path", "query", "to", "text"].map((k) => args[k]).find((v): v is string => typeof v === "string" && v.trim() !== "");
  const summary = approval.summary && "text" in approval.summary && typeof approval.summary.text === "string" ? approval.summary.text : undefined;
  const parts = [pick ? `内容は、${pick.trim()}` : summary, approval.reasons?.length ? `理由は、${approval.reasons.join("、")}` : undefined].filter((v): v is string => !!v);
  if (!parts.length) return undefined;
  const joined = parts.join("。");
  return joined.length > 160 ? `${joined.slice(0, 160)}…` : joined;
}

export class VoiceSessionService {
  private activeSessionId: string | null = null;
  /** 進行中の通話が Irodori-TTS v5 で読み上げているか（通話の開始時に決める） */
  private activeIrodoriV5 = false;

  constructor(private readonly d: VoiceSessionServiceDeps) {}

  /**
   * 通話中の発言に添える音声通話の決まりの種類。通話の開始時の probe で決めたものを返し、ここでは問い合わせない
   * （実行のたびに変わると、添えた決まりがぶれるため）
   */
  voiceGuideKind(): VoiceGuideKind {
    return this.activeIrodoriV5 ? "irodori-v5" : "basic";
  }

  hasActiveSession(): boolean {
    return this.activeSessionId !== null;
  }

  async status(baseUrlOverride?: string): Promise<VoiceStatus> {
    const settings = await this.d.stores.settings.get();
    const voice = settings.voice;
    const baseUrl = (baseUrlOverride ?? voice?.baseUrl ?? DEFAULT_SPEECH_URL).trim() || DEFAULT_SPEECH_URL;
    const probe = await this.d.speech.probe(baseUrl);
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
    /** この通話で送った発言（Bot の連鎖の発端）。そこから頼まれた先の Bot の承認も、声で聞く */
    const callChains = new Set<string>();
    /** 声で聞く承認（古い順）。先頭を聞いている */
    const approvalQueue: ToolApproval[] = [];
    let askingApproval: ToolApproval | null = null;
    let approvalTimer: ReturnType<typeof setTimeout> | null = null;
    let markerWritten = false;

    let transcription: RealtimeTranscriptionSession | null = null;
    const hubAbort = new AbortController();

    // 実行・読み上げ状態
    let currentRunId: string | null = null;
    /**
     * 読み上げを止めた実行。止めた後に届く delta・最後の flush・承認の案内も含め、この実行の文はもう読まない。
     * 止める（abort）のは非同期で、止まり切るまでの間にも文が届くため、実行が終わるまで覚えておく
     */
    const mutedRuns = new Set<string>();
    /** 今の実行が回答の本文を書き始めたか（話し始めの検知で、読み上げていた実行の残りを読まないようにするかの判断に使う） */
    let currentRunHasText = false;
    /**
     * 今の実行で動いている道具の呼び出し。言い足し（steer）は「今の返答が書き終わってから」会話に入るため、
     * 道具の実行中なら道具の結果と一緒に次の生成の前に届くが、考え中・回答中だと前の質問への答えが書き終わって
     * 読み上げられてしまう。言い足しにするのは道具の実行中だけにする
     */
    const runningTools = new Set<string>();
    /** 実行の終わり（run.completed / run.failed）を待つもの */
    const runFinishWaiters = new Map<string, Array<() => void>>();
    /** 確定した発言を 1 つずつ順に処理する（前の発言の abort 待ちと次の発言が混ざらないように） */
    let turnChain: Promise<void> = Promise.resolve();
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
      if (runId && mutedRuns.has(runId)) return;
      const prepared = prepareSpeechText(text, {
        preserveIrodoriV5Tags: irodoriV5Active,
        irodoriState: irodoriV5Active ? irodoriState : undefined,
      });
      if (prepared.endSession) sawEndSession = true;
      if (prepared.speakText) {
        ttsQueue.push({ speakText: prepared.speakText, displayText: prepared.displayText, runId });
        void pumpTts();
      } else if (prepared.endSession && !ttsRunning && ttsQueue.length === 0 && currentRunId === null) {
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
          if (item.runId && mutedRuns.has(item.runId)) continue;
          const segId = nextSegmentId++;
          const ac = new AbortController();
          ttsAbort = ac;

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
          // 終話は実行が終わってから（途中の文に [[END_SESSION]] があっても切らない。run.completed 側でも見る）
          if (sawEndSession && ttsQueue.length === 0 && currentRunId === null) {
            endSessionLater();
          } else if (currentRunId === null && pendingPlaybackSegments.size === 0) {
            emitStatus("listening");
          }
        }
      }
    };

    /** 今の実行の残りを読まないようにする（音も止めるのは clearTts） */
    const muteCurrentRun = () => {
      if (currentRunId) mutedRuns.add(currentRunId);
    };

    /** 実行が終わるまで待つ。届かなくても上限で進める */
    const waitRunFinished = (runId: string, timeoutMs = 8_000) =>
      new Promise<void>((resolve) => {
        if (currentRunId !== runId || closed) return resolve();
        const timer = setTimeout(done, timeoutMs);
        function done() {
          clearTimeout(timer);
          resolve();
        }
        const list = runFinishWaiters.get(runId) ?? [];
        list.push(done);
        runFinishWaiters.set(runId, list);
      });

    const resolveRunFinished = (runId: string) => {
      const list = runFinishWaiters.get(runId);
      runFinishWaiters.delete(runId);
      for (const done of list ?? []) done();
    };

    /** 今の実行を止め、読み上げを止め、終わるまで待つ（次の発言を新しい実行として始めるため） */
    const cancelCurrentRun = async (reason: "barge_in" | "abort") => {
      const runId = currentRunId;
      muteCurrentRun();
      clearTts(reason);
      if (!runId) return;
      await abortTargetRun();
      await waitRunFinished(runId);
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
          const sent = await this.d.bots.send(targetBotId, { text }, { override, voice: true });
          callChains.add(sent.inboxId);
          // 言い足しにできず順番待ちになったら、今の実行を止めて順番待ちの発言から始めさせる
          if (sent.status === "queued" && currentRunId !== null) await cancelCurrentRun("abort");
        } else if (sessionId) {
          // 道具の実行中の言い足しは steer で差し込む。差し込めなければ止めて新しい実行にする
          if (currentRunId !== null && runningTools.size > 0) {
            const steered = await this.d.chat.steer(sessionId, { text }, { voice: true });
            if (steered) return;
            await cancelCurrentRun("abort");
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

    /**
     * 確定した発言を処理する。turnChain で 1 つずつ順に呼ぶ。
     * - 道具の実行中：言い足し（steer）として送る。道具の結果と一緒に、次の生成の前に会話に入る
     * - 考え中・回答中：その実行を止め、終わるのを待ってから新しい実行として送る（止めた実行の発言は履歴に残るので、
     *   モデルは前の発言も踏まえて答える）
     * - 前の返答の読み上げだけが残っている：読み上げを止めて送る
     */
    const handleFinalTranscript = async (text: string) => {
      if (closed) return;
      // 承認を聞いている間の発言は、答えとしてだけ扱う（止めずに待っている実行を、言い足しや中止で崩さない）
      if (askingApproval) {
        const answer = voiceApprovalAnswer(text);
        if (answer) await decideVoiceApproval(askingApproval.id, answer, "voice");
        else enqueueSpeech("承認か拒否で答えてください。");
        return;
      }
      const steerable = currentRunId !== null && runningTools.size > 0 && !mutedRuns.has(currentRunId);
      if (currentRunId !== null && !steerable) {
        await cancelCurrentRun("barge_in");
      } else if (isAiSpeaking()) {
        clearTts("barge_in");
      }

      await sendUserUtterance(text);
    };

    /** 声で聞く承認か。通話相手の会話のもの、またはこの通話で頼んだことから始まった連鎖のもの */
    const inCall = (a: ToolApproval): boolean => {
      if (a.sessionId === sessionId) return true;
      const chain = this.d.bots.chainOfRun(a.agentId, a.runId);
      return chain !== undefined && callChains.has(chain);
    };

    const clearApprovalTimer = () => {
      if (approvalTimer) {
        clearTimeout(approvalTimer);
        approvalTimer = null;
      }
    };

    const promptOf = async (a: ToolApproval): Promise<VoiceApprovalPrompt> => {
      const [agent, provider] = await Promise.all([
        this.d.stores.agents.get(a.agentId),
        a.origin ? this.d.stores.toolProviders.get(a.origin.providerId) : Promise.resolve(null),
      ]);
      const label = provider?.tools.find((t) => t.name === (a.origin?.tool ?? a.tool))?.label;
      const detail = voiceApprovalDetail(a);
      return { id: a.id, agentName: agent?.name ?? a.agentId, tool: a.tool, ...(label ? { label } : {}), ...(detail ? { detail } : {}), expiresAt: a.expiresAt };
    };

    /** 先頭の承認を読み上げ、画面に承認・拒否のダイアログを出す */
    const askNextApproval = async () => {
      if (closed || askingApproval || approvalQueue.length === 0) return;
      const a = approvalQueue[0]!;
      askingApproval = a;
      const prompt = await promptOf(a);
      if (closed || askingApproval?.id !== a.id) return;
      sendSafe({ type: "approval.prompt", approval: prompt });
      emitStatus("waiting_approval", prompt.label ?? a.tool, a.runId);
      const who = a.agentId === agentId ? "" : `${prompt.agentName}が、`;
      enqueueSpeech(`${who}「${prompt.label ?? a.tool}」の承認を求めています。${prompt.detail ? `${prompt.detail}。` : ""}承認しますか。`);
      clearApprovalTimer();
      approvalTimer = setTimeout(() => {
        void decideVoiceApproval(a.id, "deny", "timeout");
      }, VOICE_APPROVAL_TIMEOUT_MS);
    };

    /** 聞いている・並んでいる承認を外し、画面のダイアログを閉じて次へ進む */
    const dropApproval = (id: string, status: Exclude<ToolApproval["status"], "pending">) => {
      const i = approvalQueue.findIndex((x) => x.id === id);
      if (i >= 0) approvalQueue.splice(i, 1);
      if (askingApproval?.id !== id) return;
      askingApproval = null;
      clearApprovalTimer();
      sendSafe({ type: "approval.closed", approvalId: id, status });
      void askNextApproval();
    };

    const enqueueApproval = (a: ToolApproval) => {
      if (approvalQueue.some((x) => x.id === a.id)) return;
      approvalQueue.push(a);
      void askNextApproval();
    };

    /** 承認か拒否だけで決める（登録の候補は使わない） */
    const decideVoiceApproval = async (id: string, decision: "approve" | "deny", by: "voice" | "button" | "timeout") => {
      if (!approvalQueue.some((x) => x.id === id)) return;
      const note = by === "timeout" ? "音声通話中に答えがなかったため見送りました" : by === "voice" ? "音声通話で答えました" : undefined;
      try {
        const row = await this.d.approvals.decide(id, decision, note ? { note } : {});
        enqueueSpeech(by === "timeout" ? "答えがなかったので、見送りました。" : row.status === "approved" ? "承認しました。" : "拒否しました。");
        dropApproval(id, row.status === "pending" ? "cancelled" : row.status);
      } catch (e) {
        // 画面や別の端末で先に決まっていた。決まった知らせ（approval.resolved）で外れる
        this.d.logger.info("voice approval not decided", { id, error: String(e) });
        const cur = await this.d.stores.approvals.get(id).catch(() => null);
        if (cur && cur.status !== "pending") dropApproval(id, cur.status);
      }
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
          const ae = ev.event;
          if (ae.type === "approval.requested" || ae.type === "approval.resolved") {
            if (ae.type === "approval.resolved") {
              if (ae.approval.status !== "pending") dropApproval(ae.approval.id, ae.approval.status);
            } else if (inCall(ae.approval)) {
              enqueueApproval(ae.approval);
            }
            if (ev.sessionId !== sessionId) continue;
          }
          if (ev.sessionId !== sessionId) continue;
          const re = ev.event;

          switch (re.type) {
            case "run.started": {
              currentRunId = re.runId;
              currentRunHasText = false;
              runningTools.clear();
              sawEndSession = false;
              splitter.reset();
              irodoriState = createIrodoriTurnState();
              emitStatus("thinking", undefined, re.runId);
              break;
            }
            case "thinking.delta": {
              if (re.runId === currentRunId && !currentRunHasText) {
                emitStatus("thinking", undefined, re.runId);
              }
              break;
            }
            case "tool.started": {
              if (re.runId === currentRunId) runningTools.add(re.callId);
              emitStatus("tool", re.name, re.runId);
              break;
            }
            case "tool.completed": {
              runningTools.delete(re.callId);
              break;
            }
            case "text.delta": {
              // 今の実行の文だけを読む。止めた実行の残りの delta は読まない
              if (re.runId !== currentRunId || mutedRuns.has(re.runId)) break;
              if (re.delta.trim()) currentRunHasText = true;
              const sentences = splitter.push(re.delta);
              for (const s of sentences) enqueueSpeech(s, re.runId);
              break;
            }
            case "approval.requested":
            case "approval.resolved":
              // 上で声の承認として扱った
              break;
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
              if (re.runId !== currentRunId) break;
              if (mutedRuns.has(re.runId)) splitter.reset();
              else for (const rest of splitter.flush()) enqueueSpeech(rest, re.runId);
              irodoriState = createIrodoriTurnState();
              break;
            }
            case "run.completed":
            case "run.failed": {
              if (re.runId === currentRunId) {
                if (mutedRuns.has(re.runId)) splitter.reset();
                else for (const rest of splitter.flush()) enqueueSpeech(rest, re.runId);
                currentRunId = null;
                currentRunHasText = false;
                runningTools.clear();
              }
              mutedRuns.delete(re.runId);
              resolveRunFinished(re.runId);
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
        this.activeIrodoriV5 = false;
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
      // 聞いていた承認は待ったままにする（画面のカードと端末への通知で決められる）
      clearApprovalTimer();
      approvalQueue.length = 0;
      askingApproval = null;
      for (const runId of [...runFinishWaiters.keys()]) resolveRunFinished(runId);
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
        irodoriV5Active = isIrodoriV5Probe(probe);
        if (this.activeSessionId === connId) this.activeIrodoriV5 = irodoriV5Active;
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
                // 音はすぐ止める。実行は止めない（咳払いや物音かもしれない）が、読み上げていた実行の残りはもう読まない。
                // 前の返答の再生だけが残っていて今の実行がまだ考え中なら、その実行は止めない（言い足しになる）
                // 承認を聞いている間は、待っている実行の続き（承認の後の答え）を読めるように止めない
                if (currentRunHasText && !askingApproval) muteCurrentRun();
                clearTts("barge_in");
                emitStatus("listening");
              }
            },
            onTranscript: (text, final) => {
              if (closed) return;
              if (!final) {
                resetSilenceTimer();
                sendSafe({ type: "user.transcript", text, final: false });
                if (!askingApproval) draftTarget(text);
                return;
              }
              resetSilenceTimer();
              const finalText = text.trim();
              // 咳払い・物音などの空文字は無視し、仮吹き出しだけ消す
              sendSafe({ type: "user.transcript", text: finalText, final: true });
              if (!finalText) return;
              turnChain = turnChain
                .then(() => handleFinalTranscript(finalText))
                .catch((e) => this.d.logger.warn("voice turn failed", { error: String(e) }));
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
        // 通話を始める前から待っている、この会話の承認も声で聞く
        void this.d.approvals
          .list()
          .then((list) => list.filter((a) => a.sessionId === sessionId).forEach(enqueueApproval))
          .catch((e) => this.d.logger.warn("voice pending approvals not loaded", { error: String(e) }));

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
            muteCurrentRun();
            clearTts("interrupt");
            void abortTargetRun();
            emitStatus("listening");
            break;
          case "approval.decide":
            void decideVoiceApproval(ev.approvalId, ev.decision, "button");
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
