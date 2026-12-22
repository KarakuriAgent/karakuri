import { Worker } from "node:worker_threads";
import { resolve as resolveCatalog, urlOf } from "chibi-runtime";
import {
  emptyVoiceCapabilities,
  invalid,
  type ChibiVoiceProviderConfig,
  type Logger,
  type SynthesizedStream,
  type VoiceModelDescriptor,
  type VoiceModelImportUrlInput,
  type VoiceModelUpdateInput,
  type VoiceModelUploadInput,
  type VoiceProviderAdapter,
  type VoiceProviderConfig,
  type VoiceProviderProbeResult,
} from "@karakuri/core";
import { assertValidGguf, buildMonoS16Wav, MAX_GGUF_BYTES, sha256Hex } from "./gguf.js";
import { ChibiModelStore, type CustomChibiModelRecord } from "./store.js";

export { ChibiModelStore } from "./store.js";
export { assertValidGguf, buildMonoS16Wav, float32ToS16lePcm, MAX_GGUF_BYTES } from "./gguf.js";

const DEFAULT_TTS_VOICES = ["mio", "yamato"];
const PCM_CHUNK_BYTES = 16_384; // 約 0.34 秒分 @ 24kHz s16le

interface BuiltinModelDef {
  modelId: string;
  catalogName: string;
  name: string;
  task: "tts" | "yomi";
  sampleRate?: number;
  voices?: string[];
  options?: string[];
}

const BUILTIN_MODELS: BuiltinModelDef[] = [
  {
    modelId: "chibi-tts:int8",
    catalogName: "chibi-tts:int8",
    name: "chibi-tts (int8・高音質)",
    task: "tts",
    sampleRate: 24_000,
    voices: DEFAULT_TTS_VOICES,
    options: ["speed"],
  },
  {
    modelId: "chibi-tts:int4",
    catalogName: "chibi-tts:int4",
    name: "chibi-tts (int4・超軽量)",
    task: "tts",
    sampleRate: 24_000,
    voices: DEFAULT_TTS_VOICES,
    options: ["speed"],
  },
  {
    modelId: "chibi-yomi:int8",
    catalogName: "chibi-yomi:int8",
    name: "chibi-yomi (int8・読み辞書)",
    task: "yomi",
  },
  {
    modelId: "chibi-yomi:int4",
    catalogName: "chibi-yomi:int4",
    name: "chibi-yomi (int4・読み辞書)",
    task: "yomi",
  },
];

interface WorkerPending {
  worker: Worker;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class ChibiWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, WorkerPending>();
  private queue: Promise<void> = Promise.resolve();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const workerUrl = new URL("./worker.mjs", import.meta.url);
    const w = new Worker(workerUrl);
    w.unref();
    w.on("message", (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || "chibi worker error"));
    });
    w.on("error", (err) => {
      this.fail(w, err instanceof Error ? err : new Error(String(err)));
    });
    w.on("exit", (code) => {
      this.fail(w, new Error(`chibi worker exited with code ${code}`));
    });
    this.worker = w;
    return w;
  }

  /** 止まった worker の分だけを失敗にする。error の後に遅れて届く exit で、作り直した worker を巻き込まない */
  private fail(w: Worker, err: Error): void {
    if (this.worker === w) this.worker = null;
    for (const [id, p] of this.pending) {
      if (p.worker !== w) continue;
      this.pending.delete(id);
      p.reject(err);
    }
  }

  /** Worker 呼び出しを直列化して WASM の同時アクセスを防ぐ */
  call<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const run = async (): Promise<T> => {
      if (signal?.aborted) throw new Error("chibi synthesis aborted");
      const w = this.ensureWorker();
      const id = this.nextId++;
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => {
          this.pending.delete(id);
          reject(new Error("chibi synthesis aborted"));
        };
        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
        }
        this.pending.set(id, {
          worker: w,
          resolve: (val) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(val as T);
          },
          reject: (err) => {
            signal?.removeEventListener("abort", onAbort);
            reject(err);
          },
        });
        w.postMessage({ id, ...payload });
      });
    };

    const resultPromise = this.queue.then(run, run);
    this.queue = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  async close(): Promise<void> {
    if (!this.worker) return;
    const w = this.worker;
    this.fail(w, new Error("chibi worker closed"));
    await w.terminate();
  }
}

async function fetchStreamWithLimit(
  fetchFn: typeof globalThis.fetch,
  url: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalid("モデル取得 URL は http:// または https:// のみ対応しています");
  }
  const timeout = AbortSignal.timeout(120_000);
  const merged = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await fetchFn(url, { method: "GET", redirect: "follow", signal: merged });
  if (!res.ok || !res.body) {
    throw invalid(`モデルファイルの取得に失敗しました (${res.status} ${res.statusText})`);
  }
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw invalid(`モデルサイズが上限（${Math.round(maxBytes / (1024 * 1024))} MB）を超えています`);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw invalid(`モデルサイズが上限（${Math.round(maxBytes / (1024 * 1024))} MB）を超えています`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("chibi synthesis aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export interface ChibiVoiceAdapterOptions {
  /** モデルキャッシュ・FT カスタムモデルを保存するディレクトリ（例: <dataDir>/voice-models/chibi） */
  modelsDir: string;
  fetch?: typeof globalThis.fetch;
  logger?: Logger;
  /** テスト用：Worker の実推論を差し替えるフック */
  workerOverride?: {
    inspect(task: "tts" | "yomi" | "asr", bytes: Uint8Array): Promise<{ voices: string[]; sampleRate?: number }>;
    synthesize(req: {
      modelKey: string;
      ttsBytes: Uint8Array;
      yomiKey: string;
      yomiBytes: Uint8Array;
      wordsText: string;
      text: string;
      voice?: string;
      speed?: number;
    }): Promise<{ pcm: Uint8Array; sampleRate: number }>;
    evict?(modelKey: string): Promise<void>;
  };
}

export function createChibiVoiceAdapter(opts: ChibiVoiceAdapterOptions): VoiceProviderAdapter & {
  readonly store: ChibiModelStore;
  close(): Promise<void>;
} {
  const store = new ChibiModelStore(opts.modelsDir);
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const workerClient = opts.workerOverride ? null : new ChibiWorkerClient();
  const inflightDownloads = new Map<string, Promise<Uint8Array>>();

  async function ensureCatalogBytes(catalogName: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; key: string }> {
    const { entry, file } = resolveCatalog(catalogName);
    const cacheFilename = `${entry.name}-${file.type}-${file.sha256.slice(0, 12)}-${file.file.split("/").pop()}`;
    const cached = store.readCachedFile(cacheFilename, file.sha256, file.size);
    if (cached) return { bytes: cached, key: `catalog:${catalogName}:${file.sha256.slice(0, 12)}` };

    let dl = inflightDownloads.get(cacheFilename);
    if (!dl) {
      const targetUrl = urlOf(catalogName);
      if (!targetUrl) {
        throw invalid(`chibi 公式モデル "${catalogName}" の配布 URL が見つかりません`);
      }
      opts.logger?.info("chibi 公式モデルをダウンロードします", { catalogName, size: file.size });
      dl = (async () => {
        const bytes = await fetchStreamWithLimit(fetchFn, targetUrl, Math.max(MAX_GGUF_BYTES, file.size + 1024));
        if (bytes.byteLength !== file.size || sha256Hex(bytes) !== file.sha256) {
          throw invalid(`chibi 公式モデル "${catalogName}" のチェックサム検証に失敗しました`);
        }
        store.writeCachedFile(cacheFilename, bytes);
        return bytes;
      })().finally(() => {
        inflightDownloads.delete(cacheFilename);
      });
      inflightDownloads.set(cacheFilename, dl);
    }
    // ダウンロードはほかの読み上げと共有するので、止めるのは待つことだけにする
    const bytes = await untilAborted(dl, signal);
    return { bytes, key: `catalog:${catalogName}:${file.sha256.slice(0, 12)}` };
  }

  async function inspectBytes(task: "tts" | "yomi" | "asr", bytes: Uint8Array): Promise<{ voices: string[]; sampleRate?: number }> {
    if (opts.workerOverride) return opts.workerOverride.inspect(task, bytes);
    return workerClient!.call<{ voices: string[]; sampleRate?: number }>({ op: "inspect", task, bytes });
  }

  /** 手で置いたモデルは話者が分からないので、中身を 1 度だけ調べる */
  const inspectedLocals = new Map<string, Promise<{ voices: string[]; sampleRate?: number }>>();
  async function withVoices(rec: CustomChibiModelRecord): Promise<CustomChibiModelRecord> {
    if (rec.task !== "tts" || rec.voices?.length) return rec;
    let found = inspectedLocals.get(rec.sha256);
    if (!found) {
      found = (async () => inspectBytes("tts", store.readCustomBytes(rec.modelId).bytes))().catch((e) => {
        opts.logger?.warn("chibi のモデルの話者を調べられませんでした", { modelId: rec.modelId, error: e instanceof Error ? e.message : String(e) });
        return { voices: [] };
      });
      inspectedLocals.set(rec.sha256, found);
    }
    const { voices, sampleRate } = await found;
    return { ...rec, ...(voices.length > 0 ? { voices } : {}), ...(sampleRate ? { sampleRate } : {}) };
  }

  async function evictModel(modelKey: string): Promise<void> {
    if (opts.workerOverride) {
      await opts.workerOverride.evict?.(modelKey);
      return;
    }
    await workerClient!.call({ op: "evict", modelKey });
  }

  function listBuiltinDescriptors(provider: ChibiVoiceProviderConfig): VoiceModelDescriptor[] {
    const preferInt4 = provider.defaultQuant === "int4";
    const ordered = preferInt4
      ? [BUILTIN_MODELS[1]!, BUILTIN_MODELS[0]!, BUILTIN_MODELS[3]!, BUILTIN_MODELS[2]!]
      : BUILTIN_MODELS;
    return ordered.map((b) => {
      const { file } = resolveCatalog(b.catalogName);
      return {
        id: `${provider.id}/${b.modelId}`,
        providerId: provider.id,
        modelId: b.modelId,
        name: b.name,
        task: b.task,
        source: "builtin",
        ...(b.sampleRate ? { sampleRate: b.sampleRate } : {}),
        architecture: b.task === "tts" ? "chibi-tts" : "chibi-yomi",
        ...(b.voices ? { voices: b.voices } : {}),
        ...(b.options ? { options: b.options } : {}),
        fileSizeBytes: file.size,
        sha256: file.sha256,
      };
    });
  }

  async function probe(provider: VoiceProviderConfig): Promise<VoiceProviderProbeResult> {
    if (provider.kind !== "chibi") {
      return {
        connected: false,
        models: [],
        capabilities: emptyVoiceCapabilities(),
        error: "chibi 以外のプロバイダー設定です",
      };
    }
    const builtins = listBuiltinDescriptors(provider);
    const customs = await Promise.all(store.listCustomRecords().map(async (rec) => store.toDescriptor(provider.id, await withVoices(rec))));
    return {
      connected: true,
      models: [...customs, ...builtins],
      capabilities: {
        serverVad: false,
        transcriptMode: false,
        focusVoice: false,
        voiceCaption: false,
        instructions: false,
        speed: true,
        keywords: false,
        irodoriV5Tags: false,
      },
    };
  }

  async function resolveYomi(provider: ChibiVoiceProviderConfig, preferredYomiId?: string, signal?: AbortSignal) {
    const yomiId = preferredYomiId || provider.yomiModelId || (provider.defaultQuant === "int4" ? "chibi-yomi:int4" : "chibi-yomi:int8");
    const wordsRes = await ensureCatalogBytes("chibi-yomi:words", signal);
    const wordsText = new TextDecoder().decode(wordsRes.bytes);

    if (yomiId === "chibi-yomi" || yomiId === "chibi-yomi:int8" || yomiId === "chibi-yomi:int4") {
      const catalogName = yomiId === "chibi-yomi" ? "chibi-yomi:int8" : yomiId;
      const yomiRes = await ensureCatalogBytes(catalogName, signal);
      return { yomiKey: yomiRes.key, yomiBytes: yomiRes.bytes, wordsText };
    }
    const custom = store.readCustomBytes(yomiId);
    return { yomiKey: `custom:${custom.record.modelId}:${custom.record.sha256.slice(0, 12)}`, yomiBytes: custom.bytes, wordsText };
  }

  async function resolveTts(provider: ChibiVoiceProviderConfig, modelId?: string, signal?: AbortSignal) {
    const defaultId = provider.defaultQuant === "int4" ? "chibi-tts:int4" : "chibi-tts:int8";
    const target = modelId?.trim() || defaultId;
    if (target === "chibi-tts" || target === "chibi-tts:int8" || target === "chibi-tts:int4") {
      const catalogName = target === "chibi-tts" ? defaultId : target;
      const res = await ensureCatalogBytes(catalogName, signal);
      return { modelKey: res.key, ttsBytes: res.bytes, yomiOverride: undefined as string | undefined };
    }
    const custom = store.readCustomBytes(target);
    if (custom.record.task !== "tts") {
      throw invalid(`モデル "${target}" は TTS モデルではありません（task=${custom.record.task}）`);
    }
    return {
      modelKey: `custom:${custom.record.modelId}:${custom.record.sha256.slice(0, 12)}`,
      ttsBytes: custom.bytes,
      yomiOverride: custom.record.yomiModelId,
    };
  }

  async function synthesize(req: {
    provider: VoiceProviderConfig;
    modelId?: string;
    text: string;
    tts: { voice: string; speed?: number };
    responseFormat: "wav" | "pcm";
    signal?: AbortSignal;
  }): Promise<SynthesizedStream> {
    if (req.provider.kind !== "chibi") {
      throw invalid("chibi 以外のプロバイダー設定です");
    }
    const ttsRes = await resolveTts(req.provider, req.modelId, req.signal);
    const yomiRes = await resolveYomi(req.provider, ttsRes.yomiOverride, req.signal);
    if (req.signal?.aborted) throw new Error("chibi synthesis aborted");

    const synthPayload = {
      modelKey: ttsRes.modelKey,
      ttsBytes: ttsRes.ttsBytes,
      yomiKey: yomiRes.yomiKey,
      yomiBytes: yomiRes.yomiBytes,
      wordsText: yomiRes.wordsText,
      text: req.text,
      voice: req.tts.voice,
      speed: req.tts.speed ?? 1,
    };

    const { pcm, sampleRate } = opts.workerOverride
      ? await opts.workerOverride.synthesize(synthPayload)
      : await workerClient!.call<{ pcm: Uint8Array; sampleRate: number }>(
          { op: "synthesize", ...synthPayload },
          req.signal,
        );

    const payload = req.responseFormat === "wav" ? buildMonoS16Wav(pcm, sampleRate) : pcm;

    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (let off = 0; off < payload.byteLength; off += PCM_CHUNK_BYTES) {
        if (req.signal?.aborted) break;
        yield payload.subarray(off, Math.min(off + PCM_CHUNK_BYTES, payload.byteLength));
      }
    }

    return {
      sampleRate,
      chunks: chunks(),
    };
  }

  async function uploadModel(provider: VoiceProviderConfig, input: VoiceModelUploadInput): Promise<VoiceModelDescriptor> {
    assertValidGguf(input.bytes, input.filename);
    let inspected: { voices: string[]; sampleRate?: number };
    try {
      inspected = await inspectBytes(input.task, input.bytes);
    } catch (err) {
      throw invalid(`chibi モデルとしての検証に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    }
    const voices = input.voices && input.voices.length > 0 ? input.voices : inspected.voices;
    const record = store.saveCustomModel({
      id: input.id,
      name: input.name,
      task: input.task,
      filename: input.filename,
      bytes: input.bytes,
      source: "uploaded",
      ...(voices.length > 0 ? { voices } : {}),
      ...(inspected.sampleRate ? { sampleRate: inspected.sampleRate } : {}),
      ...(input.yomiModelId ? { yomiModelId: input.yomiModelId } : {}),
    });
    return store.toDescriptor(provider.id, record);
  }

  async function importModelFromUrl(
    provider: VoiceProviderConfig,
    input: VoiceModelImportUrlInput,
  ): Promise<VoiceModelDescriptor> {
    const bytes = await fetchStreamWithLimit(fetchFn, input.url, MAX_GGUF_BYTES);
    assertValidGguf(bytes, input.url);
    let inspected: { voices: string[]; sampleRate?: number };
    try {
      inspected = await inspectBytes(input.task, bytes);
    } catch (err) {
      throw invalid(`chibi モデルとしての検証に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    }
    const voices = input.voices && input.voices.length > 0 ? input.voices : inspected.voices;
    const filename = new URL(input.url).pathname.split("/").pop() || `${input.id || "model"}.gguf`;
    const record = store.saveCustomModel({
      id: input.id,
      name: input.name,
      task: input.task,
      filename: filename.endsWith(".gguf") ? filename : `${filename}.gguf`,
      bytes,
      source: "url",
      sourceUrl: input.url,
      ...(voices.length > 0 ? { voices } : {}),
      ...(inspected.sampleRate ? { sampleRate: inspected.sampleRate } : {}),
      ...(input.yomiModelId ? { yomiModelId: input.yomiModelId } : {}),
    });
    return store.toDescriptor(provider.id, record);
  }

  async function updateModel(
    provider: VoiceProviderConfig,
    modelId: string,
    patch: VoiceModelUpdateInput,
  ): Promise<VoiceModelDescriptor> {
    const rec = store.updateCustomModel(modelId, patch);
    return store.toDescriptor(provider.id, rec);
  }

  async function deleteModel(provider: VoiceProviderConfig, modelId: string): Promise<void> {
    const existing = store.getCustomRecord(modelId);
    store.deleteCustomModel(modelId);
    if (existing) {
      await evictModel(`custom:${existing.modelId}:${existing.sha256.slice(0, 12)}`).catch(() => undefined);
    }
    void provider;
  }

  return {
    kind: "chibi",
    store,
    probe,
    synthesize,
    uploadModel,
    importModelFromUrl,
    updateModel,
    deleteModel,
    close: async () => {
      await workerClient?.close();
    },
  };
}
