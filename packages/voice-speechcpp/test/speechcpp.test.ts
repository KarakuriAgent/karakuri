import { describe, expect, it } from "vitest";
import {
  buildMonoS16Wav,
  createSpeechCppBackend,
  createSpeechCppVoiceAdapter,
  StreamingPcmResampler,
  type WebSocketLike,
} from "../src/index.js";

class MockRealtimeWs implements WebSocketLike {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  private listeners = {
    open: [] as Array<() => void>,
    message: [] as Array<(ev: { data: unknown }) => void>,
    error: [] as Array<(ev: unknown) => void>,
    close: [] as Array<(ev: { code?: number; reason?: string }) => void>,
  };

  addEventListener(type: "open" | "message" | "error" | "close", listener: any): void {
    this.listeners[type].push(listener);
  }

  send(data: string | Uint8Array): void {
    const parsed = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    this.sent.push(parsed);
    if (parsed.type === "session.update") {
      queueMicrotask(() => this.emitMessage({ type: "session.updated", session: parsed.session }));
    }
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  emitOpenAndCreated(): void {
    for (const fn of this.listeners.open) fn();
    this.emitMessage({ type: "session.created", session: { id: "rt_1" } });
  }

  emitMessage(obj: Record<string, unknown>): void {
    const text = JSON.stringify(obj);
    for (const fn of this.listeners.message) fn({ data: text });
  }
}

describe("@karakuri/voice-speechcpp", () => {
  it("resamples 16kHz s16le to 24kHz across odd-byte chunk boundaries", () => {
    const resampler = new StreamingPcmResampler(16_000, 24_000);
    // 160 samples @ 16kHz (10ms) = 320 bytes → ~240 samples @ 24kHz = 480 bytes
    const src = new Int16Array(160);
    for (let i = 0; i < src.length; i++) src[i] = Math.round(Math.sin((i / 160) * Math.PI * 2) * 12000);
    const bytes = new Uint8Array(src.buffer);

    // Split across odd byte offsets (7, 50, rest)
    const c1 = resampler.push(bytes.subarray(0, 7));
    const c2 = resampler.push(bytes.subarray(7, 57));
    const c3 = resampler.push(bytes.subarray(57));

    const totalBytes = c1.byteLength + c2.byteLength + c3.byteLength;
    expect(totalBytes % 2).toBe(0);
    const outSamples = totalBytes / 2;
    expect(outSamples).toBeGreaterThanOrEqual(238);
    expect(outSamples).toBeLessThanOrEqual(241);
  });

  it("builds a valid 44-byte PCM WAV header", () => {
    const pcm = new Uint8Array([0x10, 0x00, 0x20, 0x00]);
    const wav = buildMonoS16Wav(pcm, 24_000);
    expect(wav.byteLength).toBe(48);
    expect(Buffer.from(wav.subarray(0, 4)).toString("ascii")).toBe("RIFF");
    expect(Buffer.from(wav.subarray(8, 12)).toString("ascii")).toBe("WAVE");
    const view = new DataView(wav.buffer);
    expect(view.getUint32(24, true)).toBe(24_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(4);
  });

  it("probes speech.cpp /v1/models, filters unsupported TTS options, and streams /v1/realtime", async () => {
    let lastTtsBody: Record<string, unknown> | undefined;
    let mockWs: MockRealtimeWs | undefined;

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/models")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "irodori-v5",
                speech: {
                  task: "synthesis",
                  name: "Irodori-TTS-v5-Small",
                  sample_rate: 48_000,
                  voices: ["none"],
                  options: [{ name: "voice" }, { name: "voice_caption" }, { name: "speed" }],
                },
              },
              {
                id: "haas-ja",
                speech: {
                  task: "recognition",
                  name: "Haas-ja-v1.5",
                  sample_rate: 16_000,
                  options: [{ name: "language" }, { name: "keywords" }, { name: "transcript_mode" }, { name: "voice" }],
                },
              },
              {
                id: "silero-vad",
                speech: { task: "detection", name: "silero-vad", sample_rate: 16_000 },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/v1/audio/speech")) {
        lastTtsBody = JSON.parse(String(init?.body));
        // Send 5 bytes + 3 bytes to test odd-byte PCM alignment on TTS output too
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array([1, 2, 3, 4, 5]));
            c.enqueue(new Uint8Array([6, 7, 8]));
            c.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "audio/pcm", "x-sample-rate": "48000" },
        });
      }
      throw new Error(`unexpected url: ${url}`);
    };

    const backend = createSpeechCppBackend({
      fetch: fakeFetch,
      createWebSocket: () => {
        mockWs = new MockRealtimeWs();
        queueMicrotask(() => mockWs!.emitOpenAndCreated());
        return mockWs;
      },
    });

    const probe = await backend.probe("http://127.0.0.1:8080/");
    expect(probe.connected).toBe(true);
    expect(probe.capabilities).toEqual({
      serverVad: true,
      transcriptMode: true,
      focusVoice: true,
      voiceCaption: true,
      instructions: false,
      speed: true,
      keywords: true,
      irodoriV5Tags: true,
    });

    // `instructions` is NOT in Irodori mock options above, so it MUST be stripped!
    const tts = await backend.synthesize({
      baseUrl: "http://127.0.0.1:8080",
      text: "こんにちは",
      tts: {
        voice: "none",
        voiceCaption: "落ち着いた声",
        instructions: "これは送られないはず",
        speed: 1.1,
      },
      responseFormat: "pcm",
    });
    expect(tts.sampleRate).toBe(48_000);
    expect(lastTtsBody).toEqual({
      input: "こんにちは",
      voice: "none",
      response_format: "pcm",
      voice_caption: "落ち着いた声",
      speed: 1.1,
    });
    const outChunks: Uint8Array[] = [];
    for await (const ch of tts.chunks) {
      expect(ch.byteLength % 2).toBe(0);
      outChunks.push(ch);
    }
    expect(outChunks.reduce((n, c) => n + c.byteLength, 0)).toBe(8);

    // Realtime transcription session
    const events: Array<{ kind: string; text?: string; final?: boolean }> = [];
    const rt = await backend.openTranscription(
      {
        baseUrl: "http://127.0.0.1:8080",
        asr: { silenceDurationMs: 600, threshold: 0.55 },
        keywords: ["アルゴリズムの犬\n改行除去", "Karakuri=カラクリ"],
      },
      {
        onSpeechStarted: () => events.push({ kind: "started" }),
        onTranscript: (text, final) => events.push({ kind: "transcript", text, final }),
        onError: (e) => events.push({ kind: "error", text: e.message }),
      },
    );

    // Verify session.update payload strictly matches speech.cpp's allowed fields
    expect(mockWs!.sent[0]).toEqual({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24_000 },
            transcription: {
              language: "ja",
              keywords: ["アルゴリズムの犬 改行除去", "Karakuri=カラクリ"],
            },
            turn_detection: {
              type: "server_vad",
              threshold: 0.55,
              prefix_padding_ms: 300,
              silence_duration_ms: 600,
            },
          },
        },
      },
    });

    // Append 16kHz audio and verify base64 append event
    rt.appendAudio(new Uint8Array(320), 16_000);
    expect(mockWs!.sent[1]?.type).toBe("input_audio_buffer.append");
    expect(typeof mockWs!.sent[1]?.audio).toBe("string");

    mockWs!.emitMessage({ type: "input_audio_buffer.speech_started" });
    mockWs!.emitMessage({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", delta: "明日の" });
    mockWs!.emitMessage({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", delta: "天気" });
    mockWs!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "i1",
      transcript: "明日の天気は？",
    });

    expect(events).toEqual([
      { kind: "started" },
      { kind: "transcript", text: "明日の", final: false },
      { kind: "transcript", text: "明日の天気", final: false },
      { kind: "transcript", text: "明日の天気は？", final: true },
    ]);

    rt.close();
    expect(mockWs!.closed).toBe(true);
  });

  it("follows the chosen voice, and asks again without it when speech.cpp does not know it", async () => {
    const asked: Array<{ voice: string | null; mode: string | null }> = [];
    let ws: MockRealtimeWs | undefined;
    const fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith("/v1/models")) {
        return Response.json({
          data: [
            { id: "haas", speech: { task: "recognition", options: [{ name: "voice", choices: ["krk-1"] }, { name: "transcript_mode" }] } },
            { id: "vad", speech: { task: "detection" } },
          ],
        });
      }
      const form = init!.body as FormData;
      const voice = form.get("voice") as string | null;
      asked.push({ voice, mode: form.get("transcript_mode") as string | null });
      return voice && voice !== "krk-1" ? new Response("{}", { status: 400 }) : Response.json({ text: `整えた文:${voice}` });
    }) as typeof globalThis.fetch;
    const deps = {
      fetch,
      createWebSocket: () => {
        ws = new MockRealtimeWs();
        queueMicrotask(() => ws!.emitOpenAndCreated());
        return ws;
      },
    };
    const probed = await createSpeechCppVoiceAdapter(deps).probe({ id: "s", name: "s", kind: "speech.cpp", baseUrl: "http://127.0.0.1:8080" });
    expect(probed.models.find((m) => m.task === "asr")?.voices).toEqual(["krk-1"]);

    const say = async (focusVoice: string, transcriptMode?: "intended") => {
      const heard = new Promise<string>((resolve, reject) => {
        void createSpeechCppBackend(deps)
          .openTranscription(
            { baseUrl: "http://127.0.0.1:8080", asr: { focusVoice, ...(transcriptMode ? { transcriptMode } : {}) } },
            { onSpeechStarted() {}, onTranscript: (t, final) => final && resolve(t), onError: reject },
          )
          .then((rt) => {
            ws!.emitMessage({ type: "input_audio_buffer.speech_started" });
            rt.appendAudio(new Uint8Array(4_800), 24_000);
            ws!.emitMessage({ type: "conversation.item.input_audio_transcription.completed", item_id: "i", transcript: "元の文" });
          }, reject);
      });
      return heard;
    };
    expect(await say("krk-1")).toBe("整えた文:krk-1");
    expect(await say("krk-9", "intended")).toBe("整えた文:null");
    expect(await say("krk-9")).toBe("元の文");
    expect(asked).toEqual([
      { voice: "krk-1", mode: null },
      { voice: "krk-9", mode: "intended" },
      { voice: null, mode: "intended" },
      { voice: "krk-9", mode: null },
    ]);
  });
});
