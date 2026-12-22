import {
  emptyVoiceCapabilities,
  isIrodoriV5Model,
  type RealtimeTranscriptionEvents,
  type RealtimeTranscriptionSession,
  type SpeechBackend,
  type SpeechProbeResult,
  type SynthesizeRequest,
  type SynthesizedStream,
  type VoiceModelDescriptor,
  type VoiceModelSummary,
  type VoiceProviderAdapter,
  type VoiceProviderProbeResult,
  type VoiceSettings,
} from "@karakuri/core";
import { StreamingPcmResampler, buildMonoS16Wav } from "./resample.js";

export { StreamingPcmResampler, buildMonoS16Wav };

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (ev: unknown) => void): void;
  addEventListener(type: "close", listener: (ev: { code?: number; reason?: string }) => void): void;
}

interface SpeechCppModelItem {
  id?: string;
  speech?: {
    task?: string;
    name?: string;
    architecture?: string;
    version?: string;
    sample_rate?: number;
    voices?: string[];
    options?: Array<{ name?: string; choices?: unknown } | string>;
  };
}

interface CachedProbe {
  result: SpeechProbeResult;
  ttsOptions: Set<string>;
  asrOptions: Set<string>;
  at: number;
}

const PROBE_TTL_MS = 30_000;
const WS_OPEN = 1;
const REALTIME_RATE = 24_000;
const PRE_SPEECH_BYTES = 19_200; // 400ms @ 24kHz s16le
const MAX_UTTERANCE_BYTES = REALTIME_RATE * 2 * 30; // 最大 30 秒分

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function toWebSocketUrl(httpBaseUrl: string, path: string): string {
  const u = new URL(path, httpBaseUrl.endsWith("/") ? httpBaseUrl : `${httpBaseUrl}/`);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.toString();
}

function extractOptionNames(raw: Array<{ name?: string } | string> | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item) out.push(item);
    else if (item && typeof item === "object" && typeof item.name === "string" && item.name) out.push(item.name);
  }
  return out;
}

/** 認識モデルの Focus mode で選べる声。voices ではなく、voice オプションの choices に出る */
function focusVoiceNames(item: SpeechCppModelItem): string[] | undefined {
  const opt = item.speech?.options?.find((o) => typeof o === "object" && o?.name === "voice");
  if (!opt || typeof opt === "string" || !Array.isArray(opt.choices)) return undefined;
  return opt.choices.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function toSummary(m: SpeechCppModelItem | undefined): VoiceModelSummary | undefined {
  if (!m?.id) return undefined;
  return {
    id: m.id,
    name: m.speech?.name || m.id,
    ...(typeof m.speech?.sample_rate === "number" ? { sampleRate: m.speech.sample_rate } : {}),
    ...(typeof m.speech?.architecture === "string" && m.speech.architecture ? { architecture: m.speech.architecture } : {}),
    ...(typeof m.speech?.version === "string" && m.speech.version ? { version: m.speech.version } : {}),
  };
}

function sanitizeKeywords(keywords: string[] | undefined): string[] {
  if (!keywords?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keywords) {
    const clean = k.replace(/[\r\n]+/g, " ").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function decodeWsText(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return null;
}

function concatBytes(chunks: Uint8Array[], maxBytes?: number): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const len = maxBytes !== undefined ? Math.min(total, maxBytes) : total;
  const out = new Uint8Array(len);
  let offset = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, len - offset);
    if (take <= 0) break;
    out.set(c.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

function defaultCreateWebSocket(url: string): WebSocketLike {
  const Ctor = (globalThis as unknown as { WebSocket?: new (u: string) => WebSocketLike }).WebSocket;
  if (!Ctor) throw new Error("Global WebSocket is not available in this Node runtime");
  return new Ctor(url);
}

export function createSpeechCppBackend(deps?: {
  fetch?: typeof globalThis.fetch;
  createWebSocket?: (url: string) => WebSocketLike;
}): SpeechBackend {
  const fetchFn = deps?.fetch ?? globalThis.fetch;
  const createWs = deps?.createWebSocket ?? defaultCreateWebSocket;
  const probeCache = new Map<string, CachedProbe>();

  const emptyCapabilities = (): SpeechProbeResult["capabilities"] => ({
    serverVad: false,
    transcriptMode: false,
    focusVoice: false,
    voiceCaption: false,
    instructions: false,
    speed: false,
    keywords: false,
    irodoriV5Tags: false,
  });

  async function probe(rawBaseUrl: string, signal?: AbortSignal): Promise<SpeechProbeResult> {
    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    if (!baseUrl) {
      return {
        connected: false,
        voices: [],
        capabilities: emptyCapabilities(),
        error: "speech.cpp の URL が未設定です",
      };
    }

    const timeout = AbortSignal.timeout(3_500);
    const mergedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

    try {
      const res = await fetchFn(`${baseUrl}/v1/models`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: mergedSignal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        return {
          connected: false,
          voices: [],
          capabilities: emptyCapabilities(),
          error: `HTTP ${res.status}${body ? `: ${body.slice(0, 160)}` : ""}`,
        };
      }

      const json = (await res.json()) as { data?: SpeechCppModelItem[] };
      const list = Array.isArray(json.data) ? json.data : [];
      const ttsModel = list.find((m) => m.speech?.task === "synthesis");
      const asrModel = list.find((m) => m.speech?.task === "recognition");
      const vadModel = list.find((m) => m.speech?.task === "detection");

      const ttsOptionsList = extractOptionNames(ttsModel?.speech?.options);
      const asrOptionsList = extractOptionNames(asrModel?.speech?.options);
      const ttsOptions = new Set(ttsOptionsList);
      const asrOptions = new Set(asrOptionsList);

      const rawVoices = Array.isArray(ttsModel?.speech?.voices)
        ? ttsModel.speech.voices.filter((v): v is string => typeof v === "string" && v.length > 0)
        : [];
      const voices = rawVoices.length > 0 ? rawVoices : ttsModel ? ["none"] : [];

      const ttsSummary = toSummary(ttsModel);
      const asrSummary = toSummary(asrModel);
      const vadSummary = toSummary(vadModel);

      const result: SpeechProbeResult = {
        connected: true,
        models: {
          ...(ttsSummary ? { tts: ttsSummary } : {}),
          ...(asrSummary ? { asr: asrSummary } : {}),
          ...(vadSummary ? { vad: vadSummary } : {}),
        },
        voices,
        capabilities: {
          serverVad: Boolean(vadModel),
          transcriptMode: asrOptions.has("transcript_mode"),
          focusVoice: asrOptions.has("voice"),
          voiceCaption: ttsOptions.has("voice_caption"),
          instructions: ttsOptions.has("instructions"),
          speed: ttsOptions.has("speed"),
          keywords: asrOptions.has("keywords"),
          irodoriV5Tags: isIrodoriV5Model(ttsSummary),
        },
        ttsOptions: ttsOptionsList,
        asrOptions: asrOptionsList,
      };

      probeCache.set(baseUrl, { result, ttsOptions, asrOptions, at: Date.now() });
      return result;
    } catch (err) {
      return {
        connected: false,
        voices: [],
        capabilities: emptyCapabilities(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function getCachedOrProbe(rawBaseUrl: string, signal?: AbortSignal): Promise<CachedProbe | undefined> {
    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    const hit = probeCache.get(baseUrl);
    if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit;
    const res = await probe(baseUrl, signal);
    return res.connected ? probeCache.get(baseUrl) : hit;
  }

  async function refineUtteranceHttp(opts: {
    baseUrl: string;
    pcm24k: Uint8Array;
    asr: VoiceSettings["asr"];
    keywords: string[];
    asrOptions: Set<string>;
  }): Promise<string | null> {
    const wav = buildMonoS16Wav(opts.pcm24k, REALTIME_RATE);
    const focusVoice = opts.asrOptions.has("voice") ? opts.asr.focusVoice?.trim() : undefined;
    const signal = AbortSignal.timeout(2_500);
    const send = (voice: string | undefined) => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "utterance.wav");
      form.append("response_format", "json");
      if (opts.asrOptions.has("language")) {
        form.append("language", "ja");
      }
      if (opts.asr.transcriptMode && opts.asrOptions.has("transcript_mode")) {
        form.append("transcript_mode", opts.asr.transcriptMode);
      }
      if (voice) form.append("voice", voice);
      if (opts.keywords.length > 0 && opts.asrOptions.has("keywords")) {
        for (const kw of opts.keywords) form.append("keywords[]", kw);
      }
      return fetchFn(`${opts.baseUrl}/v1/audio/transcriptions`, { method: "POST", body: form, signal });
    };

    let res = await send(focusVoice);
    // speech.cpp が知らない声（登録後にまだ再起動していないなど）は 400 になる。書き起こしの整形まで失わないよう、声なしで頼み直す
    if (res.status === 400 && focusVoice && opts.asr.transcriptMode === "intended") res = await send(undefined);
    if (!res.ok) return null;
    const data = (await res.json()) as { text?: string };
    return typeof data.text === "string" ? data.text : null;
  }

  async function openTranscription(
    opts: {
      baseUrl: string;
      asr: VoiceSettings["asr"];
      keywords?: string[];
    },
    events: RealtimeTranscriptionEvents,
  ): Promise<RealtimeTranscriptionSession> {
    const baseUrl = normalizeBaseUrl(opts.baseUrl);
    const probed = await getCachedOrProbe(baseUrl);
    if (!probed?.result.connected) {
      throw new Error(probed?.result.error || `speech.cpp (${baseUrl}) に接続できません`);
    }
    if (!probed.result.models?.asr) {
      throw new Error("speech.cpp に音声認識モデル（ASR）が読み込まれていません");
    }

    const cleanKeywords = sanitizeKeywords(opts.keywords);
    const caps = probed.result.capabilities;
    const needsHttpRefine =
      (opts.asr.transcriptMode === "intended" && caps.transcriptMode) ||
      (Boolean(opts.asr.focusVoice?.trim()) && caps.focusVoice);

    const wsUrl = toWebSocketUrl(baseUrl, "/v1/realtime");
    const ws = createWs(wsUrl);

    const resampler16 = new StreamingPcmResampler(16_000, REALTIME_RATE);
    const resampler24 = new StreamingPcmResampler(REALTIME_RATE, REALTIME_RATE);
    const deltaByItem = new Map<string, string>();

    let closed = false;
    let readySettled = false;

    // Utterance capture for optional HTTP transcript_mode / focusVoice refinement
    let preSpeechRing = new Uint8Array(0);
    let capturingUtterance = false;
    let utteranceChunks: Uint8Array[] = [];
    let utteranceBytes = 0;

    const pushPreSpeech = (pcm24k: Uint8Array) => {
      if (pcm24k.byteLength >= PRE_SPEECH_BYTES) {
        preSpeechRing = pcm24k.slice(pcm24k.byteLength - PRE_SPEECH_BYTES);
        return;
      }
      const total = preSpeechRing.byteLength + pcm24k.byteLength;
      if (total <= PRE_SPEECH_BYTES) {
        const next = new Uint8Array(total);
        next.set(preSpeechRing, 0);
        next.set(pcm24k, preSpeechRing.byteLength);
        preSpeechRing = next;
      } else {
        const keepPrev = PRE_SPEECH_BYTES - pcm24k.byteLength;
        const next = new Uint8Array(PRE_SPEECH_BYTES);
        next.set(preSpeechRing.subarray(preSpeechRing.byteLength - keepPrev), 0);
        next.set(pcm24k, keepPrev);
        preSpeechRing = next;
      }
    };

    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== WS_OPEN) return;
      ws.send(JSON.stringify(payload));
    };

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          closed = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error("speech.cpp Realtime セッションの初期化がタイムアウトしました"));
        }
      }, 5_000);

      const failSetup = (err: Error) => {
        if (!readySettled) {
          readySettled = true;
          clearTimeout(timer);
          reject(err);
        } else if (!closed) {
          events.onError(err);
        }
      };

      ws.addEventListener("error", (ev) => {
        const msg = ev instanceof Error ? ev.message : "speech.cpp WebSocket エラー";
        failSetup(new Error(msg));
      });

      ws.addEventListener("close", (ev) => {
        if (!readySettled) {
          failSetup(new Error(`speech.cpp WebSocket が切断されました (code=${ev.code ?? 0})`));
        } else if (!closed) {
          closed = true;
          events.onError(new Error(`speech.cpp Realtime 接続が切断されました (code=${ev.code ?? 0})`));
        }
      });

      ws.addEventListener("message", (ev) => {
        const raw = decodeWsText(ev.data);
        if (!raw) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = typeof msg.type === "string" ? msg.type : "";

        if (type === "session.created") {
          const transcription: Record<string, unknown> = { language: "ja" };
          if (caps.keywords && cleanKeywords.length > 0) {
            transcription.keywords = cleanKeywords;
          }
          const turnDetection =
            caps.serverVad
              ? {
                  type: "server_vad",
                  threshold: opts.asr.threshold ?? 0.5,
                  prefix_padding_ms: 300,
                  silence_duration_ms: opts.asr.silenceDurationMs ?? 500,
                }
              : null;

          sendJson({
            type: "session.update",
            session: {
              type: "transcription",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: REALTIME_RATE },
                  transcription,
                  turn_detection: turnDetection,
                },
              },
            },
          });
          return;
        }

        if (type === "session.updated") {
          if (!readySettled) {
            readySettled = true;
            clearTimeout(timer);
            resolve();
          }
          return;
        }

        if (type === "input_audio_buffer.speech_started") {
          if (needsHttpRefine) {
            capturingUtterance = true;
            utteranceChunks = preSpeechRing.byteLength > 0 ? [preSpeechRing] : [];
            utteranceBytes = preSpeechRing.byteLength;
          }
          events.onSpeechStarted();
          return;
        }

        if (type === "input_audio_buffer.speech_stopped") {
          events.onSpeechStopped?.();
          return;
        }

        if (type === "conversation.item.input_audio_transcription.delta") {
          const itemId = typeof msg.item_id === "string" ? msg.item_id : "_default";
          const delta = typeof msg.delta === "string" ? msg.delta : "";
          if (!delta) return;
          const next = (deltaByItem.get(itemId) ?? "") + delta;
          deltaByItem.set(itemId, next);
          events.onTranscript(next, false);
          return;
        }

        if (type === "conversation.item.input_audio_transcription.completed") {
          const itemId = typeof msg.item_id === "string" ? msg.item_id : "_default";
          deltaByItem.delete(itemId);
          const transcript = typeof msg.transcript === "string" ? msg.transcript : "";
          const captured =
            needsHttpRefine && utteranceBytes > 0 ? concatBytes(utteranceChunks, MAX_UTTERANCE_BYTES) : null;
          capturingUtterance = false;
          utteranceChunks = [];
          utteranceBytes = 0;

          if (captured && transcript.trim().length > 0) {
            void refineUtteranceHttp({
              baseUrl,
              pcm24k: captured,
              asr: opts.asr,
              keywords: cleanKeywords,
              asrOptions: probed.asrOptions,
            })
              .then((refined) => {
                if (!closed) events.onTranscript(refined ?? transcript, true);
              })
              .catch(() => {
                if (!closed) events.onTranscript(transcript, true);
              });
          } else {
            events.onTranscript(transcript, true);
          }
          return;
        }

        if (type === "conversation.item.input_audio_transcription.failed" || type === "error") {
          const errObj = msg.error as { message?: string } | undefined;
          const errMsg = errObj?.message || `speech.cpp error (${type})`;
          failSetup(new Error(errMsg));
        }
      });
    });

    return {
      appendAudio(pcm: Uint8Array, sampleRate: 16000 | 24000): void {
        if (closed || pcm.byteLength === 0) return;
        const pcm24k = sampleRate === 16_000 ? resampler16.push(pcm) : resampler24.push(pcm);
        if (pcm24k.byteLength === 0) return;

        if (needsHttpRefine) {
          if (capturingUtterance) {
            if (utteranceBytes < MAX_UTTERANCE_BYTES) {
              utteranceChunks.push(pcm24k);
              utteranceBytes += pcm24k.byteLength;
            }
          } else {
            pushPreSpeech(pcm24k);
          }
        }

        const b64 = Buffer.from(pcm24k.buffer, pcm24k.byteOffset, pcm24k.byteLength).toString("base64");
        sendJson({ type: "input_audio_buffer.append", audio: b64 });
      },
      commit(): void {
        sendJson({ type: "input_audio_buffer.commit" });
      },
      clear(): void {
        capturingUtterance = false;
        utteranceChunks = [];
        utteranceBytes = 0;
        deltaByItem.clear();
        sendJson({ type: "input_audio_buffer.clear" });
      },
      close(): void {
        if (closed) return;
        closed = true;
        try {
          ws.close(1000, "closed");
        } catch {
          // ignore
        }
      },
    };
  }

  async function synthesize(req: SynthesizeRequest): Promise<SynthesizedStream> {
    const baseUrl = normalizeBaseUrl(req.baseUrl);
    const probed = await getCachedOrProbe(baseUrl, req.signal);
    const ttsOpts = probed?.ttsOptions;

    const voice =
      req.tts.voice?.trim() ||
      probed?.result.voices[0] ||
      "none";

    const body: Record<string, unknown> = {
      input: req.text,
      voice,
      response_format: req.responseFormat,
    };

    if (req.tts.voiceCaption?.trim() && (!ttsOpts || ttsOpts.has("voice_caption"))) {
      body.voice_caption = req.tts.voiceCaption.trim();
    }
    if (req.tts.instructions?.trim() && (!ttsOpts || ttsOpts.has("instructions"))) {
      body.instructions = req.tts.instructions.trim();
    }
    if (
      typeof req.tts.speed === "number" &&
      Number.isFinite(req.tts.speed) &&
      req.tts.speed !== 1 &&
      (!ttsOpts || ttsOpts.has("speed"))
    ) {
      body.speed = req.tts.speed;
    }

    const res = await fetchFn(`${baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: req.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`speech.cpp TTS failed (${res.status}): ${detail.slice(0, 240)}`);
    }
    if (!res.body) {
      throw new Error("speech.cpp TTS returned empty body");
    }

    const headerRate = Number(res.headers.get("x-sample-rate"));
    const sampleRate =
      Number.isFinite(headerRate) && headerRate > 0
        ? headerRate
        : probed?.result.models?.tts?.sampleRate ?? 48_000;

    const reader = res.body.getReader();
    const alignPcm = req.responseFormat === "pcm" ? new StreamingPcmResampler(sampleRate, sampleRate) : null;

    async function* streamChunks(): AsyncGenerator<Uint8Array> {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const out = alignPcm ? alignPcm.push(value) : value;
          if (out.byteLength > 0) yield out;
        }
      } finally {
        reader.releaseLock();
      }
    }

    return {
      sampleRate,
      chunks: streamChunks(),
    };
  }

  return {
    kind: "speech.cpp",
    probe,
    openTranscription,
    synthesize,
  };
}

/** 複数音声プロバイダー対応の speech.cpp アダプター */
export function createSpeechCppVoiceAdapter(deps?: {
  fetch?: typeof globalThis.fetch;
  createWebSocket?: (url: string) => WebSocketLike;
}): VoiceProviderAdapter {
  const fetchFn = deps?.fetch ?? globalThis.fetch;
  const backend = createSpeechCppBackend(deps);

  async function probe(
    provider: Parameters<VoiceProviderAdapter["probe"]>[0],
    signal?: AbortSignal,
  ): Promise<VoiceProviderProbeResult> {
    if (provider.kind !== "speech.cpp") {
      return {
        connected: false,
        models: [],
        capabilities: emptyVoiceCapabilities(),
        error: "speech.cpp 以外のプロバイダー設定です",
      };
    }
    const baseUrl = normalizeBaseUrl(provider.baseUrl);
    if (!baseUrl) {
      return {
        connected: false,
        models: [],
        capabilities: emptyVoiceCapabilities(),
        error: "speech.cpp の URL が未設定です",
      };
    }

    const timeout = AbortSignal.timeout(3_500);
    const mergedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const res = await fetchFn(`${baseUrl}/v1/models`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: mergedSignal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        return {
          connected: false,
          models: [],
          capabilities: emptyVoiceCapabilities(),
          error: `HTTP ${res.status}${body ? `: ${body.slice(0, 160)}` : ""}`,
        };
      }

      const json = (await res.json()) as { data?: SpeechCppModelItem[] };
      const list = Array.isArray(json.data) ? json.data : [];
      const models: VoiceModelDescriptor[] = [];
      let hasVad = false;
      const asrOpts = new Set<string>();
      const ttsOpts = new Set<string>();
      let hasIrodoriV5 = false;

      for (const item of list) {
        if (!item?.id) continue;
        const rawTask = item.speech?.task;
        const task =
          rawTask === "synthesis"
            ? "tts"
            : rawTask === "recognition"
              ? "asr"
              : rawTask === "detection"
                ? "vad"
                : null;
        if (!task) continue;

        const options = extractOptionNames(item.speech?.options);
        const voices =
          task === "tts"
            ? (() => {
                const rawVoices = Array.isArray(item.speech?.voices)
                  ? item.speech.voices.filter((v): v is string => typeof v === "string" && v.length > 0)
                  : [];
                return rawVoices.length > 0 ? rawVoices : ["none"];
              })()
            : task === "asr"
              ? focusVoiceNames(item)
              : undefined;

        const summary = toSummary(item);
        if (task === "vad") hasVad = true;
        if (task === "asr") for (const o of options) asrOpts.add(o);
        if (task === "tts") {
          for (const o of options) ttsOpts.add(o);
          if (isIrodoriV5Model(summary)) hasIrodoriV5 = true;
        }

        models.push({
          id: `${provider.id}/${item.id}`,
          providerId: provider.id,
          modelId: item.id,
          name: item.speech?.name || item.id,
          task,
          source: "remote",
          ...(typeof item.speech?.sample_rate === "number" ? { sampleRate: item.speech.sample_rate } : {}),
          ...(typeof item.speech?.architecture === "string" && item.speech.architecture
            ? { architecture: item.speech.architecture }
            : {}),
          ...(typeof item.speech?.version === "string" && item.speech.version ? { version: item.speech.version } : {}),
          ...(voices ? { voices } : {}),
          ...(options.length > 0 ? { options } : {}),
        });
      }

      return {
        connected: true,
        models,
        capabilities: {
          serverVad: hasVad,
          transcriptMode: asrOpts.has("transcript_mode"),
          focusVoice: asrOpts.has("voice"),
          voiceCaption: ttsOpts.has("voice_caption"),
          instructions: ttsOpts.has("instructions"),
          speed: ttsOpts.has("speed"),
          keywords: asrOpts.has("keywords"),
          irodoriV5Tags: hasIrodoriV5,
        },
      };
    } catch (err) {
      return {
        connected: false,
        models: [],
        capabilities: emptyVoiceCapabilities(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    kind: "speech.cpp",
    probe,
    openTranscription(req, events) {
      if (req.provider.kind !== "speech.cpp") {
        throw new Error("speech.cpp 以外のプロバイダーです");
      }
      return backend.openTranscription(
        { baseUrl: req.provider.baseUrl, asr: req.asr, keywords: req.keywords },
        events,
      );
    },
    synthesize(req) {
      if (req.provider.kind !== "speech.cpp") {
        throw new Error("speech.cpp 以外のプロバイダーです");
      }
      return backend.synthesize({
        baseUrl: req.provider.baseUrl,
        text: req.text,
        tts: req.tts,
        responseFormat: req.responseFormat,
        signal: req.signal,
      });
    },
  };
}
