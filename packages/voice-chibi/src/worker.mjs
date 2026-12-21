// Worker Thread 内で chibi-runtime (WASM) を実行し、メインスレッドの WebSocket / HTTP をブロックしない。
import { parentPort } from "node:worker_threads";
import { place } from "chibi-runtime";
import { Speaker, runtime as ttsRuntime } from "chibi-runtime/tts";
import { runtime as yomiRuntime } from "chibi-runtime/yomi";

if (!parentPort) {
  throw new Error("chibi worker must be launched via worker_threads");
}

const MAX_CACHED_SPEAKERS = 4;

/** @type {Promise<any> | null} */
let ttsModPromise = null;
/** @type {Promise<any> | null} */
let yomiModPromise = null;

/** @type {string | null} */
let activeYomiKey = null;
/** @type {any | null} */
let activeReader = null;

/** @type {Map<string, { synthesizer: any; speaker: Speaker }>} */
const speakerCache = new Map();

function getTtsMod() {
  if (!ttsModPromise) ttsModPromise = ttsRuntime();
  return ttsModPromise;
}

function getYomiMod() {
  if (!yomiModPromise) yomiModPromise = yomiRuntime();
  return yomiModPromise;
}

async function ensureReader(yomiKey, yomiBytes, wordsText) {
  if (activeReader && activeYomiKey === yomiKey) {
    return activeReader;
  }
  const yomi = await getYomiMod();
  place(yomi, yomiBytes);
  const reader = yomi.Reader.from_reserved();
  if (wordsText) reader.set_dictionary(wordsText);
  if (activeReader) {
    try {
      activeReader.free();
    } catch {
      // ignore
    }
  }
  activeReader = reader;
  activeYomiKey = yomiKey;
  // 既存 Speaker の reader 参照も差し替える
  for (const entry of speakerCache.values()) {
    entry.speaker = new Speaker(entry.synthesizer, reader);
  }
  return reader;
}

async function ensureSpeaker(modelKey, ttsBytes, reader) {
  const cached = speakerCache.get(modelKey);
  if (cached) {
    // LRU 更新
    speakerCache.delete(modelKey);
    speakerCache.set(modelKey, cached);
    return cached.speaker;
  }
  const tts = await getTtsMod();
  place(tts, ttsBytes);
  const synthesizer = tts.Synthesizer.from_reserved();
  const speaker = new Speaker(synthesizer, reader);
  speakerCache.set(modelKey, { synthesizer, speaker });

  while (speakerCache.size > MAX_CACHED_SPEAKERS) {
    const oldestKey = speakerCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = speakerCache.get(oldestKey);
    speakerCache.delete(oldestKey);
    try {
      oldest?.synthesizer?.free();
    } catch {
      // ignore
    }
  }
  return speaker;
}

function float32ToS16lePcm(audio) {
  const buf = new ArrayBuffer(audio.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < audio.length; i++) {
    const clamped = Math.max(-1, Math.min(1, audio[i]));
    const sample = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, sample, true);
  }
  return new Uint8Array(buf);
}

parentPort.on("message", async (msg) => {
  const { id, op } = msg;
  try {
    if (op === "inspect") {
      if (msg.task === "tts") {
        const tts = await getTtsMod();
        place(tts, msg.bytes);
        const syn = tts.Synthesizer.from_reserved();
        try {
          const voices = syn.voices();
          const sampleRate = syn.sample_rate();
          parentPort.postMessage({ id, ok: true, result: { voices, sampleRate } });
        } finally {
          syn.free();
        }
        return;
      }
      if (msg.task === "yomi") {
        const yomi = await getYomiMod();
        place(yomi, msg.bytes);
        const reader = yomi.Reader.from_reserved();
        reader.free();
        parentPort.postMessage({ id, ok: true, result: { voices: [], sampleRate: undefined } });
        return;
      }
      // asr の場合はマジックチェックのみ（現フェーズは保存対応）
      parentPort.postMessage({ id, ok: true, result: { voices: [], sampleRate: 16000 } });
      return;
    }

    if (op === "evict") {
      const entry = speakerCache.get(msg.modelKey);
      if (entry) {
        speakerCache.delete(msg.modelKey);
        try {
          entry.synthesizer.free();
        } catch {
          // ignore
        }
      }
      if (activeYomiKey === msg.modelKey && activeReader) {
        try {
          activeReader.free();
        } catch {
          // ignore
        }
        activeReader = null;
        activeYomiKey = null;
      }
      parentPort.postMessage({ id, ok: true, result: null });
      return;
    }

    if (op === "synthesize") {
      const reader = await ensureReader(msg.yomiKey, msg.yomiBytes, msg.wordsText);
      const speaker = await ensureSpeaker(msg.modelKey, msg.ttsBytes, reader);
      const voices = speaker.voices;
      let chosenVoice = msg.voice;
      if (!chosenVoice || chosenVoice === "none" || !voices.includes(chosenVoice)) {
        chosenVoice = voices.includes("mio") ? "mio" : voices[0] ?? 0;
      }
      const speed = typeof msg.speed === "number" && Number.isFinite(msg.speed) && msg.speed > 0 ? msg.speed : 1;
      const { audio, sampleRate } = speaker.speak(msg.text, { voice: chosenVoice, speed });
      const pcm = float32ToS16lePcm(audio);
      parentPort.postMessage({ id, ok: true, result: { pcm, sampleRate } }, [pcm.buffer]);
      return;
    }

    throw new Error(`Unknown chibi worker op: ${op}`);
  } catch (err) {
    parentPort.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
