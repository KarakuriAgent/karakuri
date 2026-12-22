import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { conflict, invalid, notFound, type VoiceModelDescriptor } from "@karakuri/core";
import { assertValidGguf, customModelIdFor, MAX_GGUF_BYTES, normalizeCustomModelId, sha256Hex } from "./gguf.js";

export interface CustomChibiModelRecord {
  modelId: string;
  name: string;
  task: "tts" | "yomi" | "asr";
  filename: string;
  source: "uploaded" | "url" | "local";
  sourceUrl?: string;
  voices?: string[];
  sampleRate?: number;
  yomiModelId?: string;
  fileSizeBytes: number;
  sha256: string;
  createdAt: string;
}

interface ManifestDoc {
  version: 1;
  models: CustomChibiModelRecord[];
}

const RESERVED_IDS = new Set([
  "chibi-tts",
  "chibi-tts:int8",
  "chibi-tts:int4",
  "chibi-yomi",
  "chibi-yomi:int8",
  "chibi-yomi:int4",
  "chibi-asr",
  "chibi-asr:int8",
  "chibi-asr:int4",
]);

export class ChibiModelStore {
  readonly cacheDir: string;
  readonly customDir: string;
  readonly manifestPath: string;

  constructor(readonly rootDir: string) {
    this.cacheDir = join(rootDir, "cache");
    this.customDir = join(rootDir, "custom");
    this.manifestPath = join(rootDir, "manifest.json");
  }

  private ensureDirs(): void {
    mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.customDir, { recursive: true, mode: 0o700 });
  }

  private readManifest(): ManifestDoc {
    try {
      const raw = readFileSync(this.manifestPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<ManifestDoc>;
      if (Array.isArray(parsed.models)) {
        return { version: 1, models: parsed.models };
      }
    } catch {
      // 未作成または壊れていた場合は空から作り直す
    }
    return { version: 1, models: [] };
  }

  private writeManifest(doc: ManifestDoc): void {
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.manifestPath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2), { mode: 0o600 });
    renameSync(tmp, this.manifestPath);
  }

  customFilePath(filename: string): string {
    const safe = basename(filename);
    if (!safe || safe !== filename || !safe.endsWith(".gguf")) {
      throw invalid("不正なファイル名です");
    }
    return join(this.customDir, safe);
  }

  /** manifest + custom/*.gguf（手動配置）を結合して返す */
  listCustomRecords(): CustomChibiModelRecord[] {
    const doc = this.readManifest();
    const byFile = new Map<string, CustomChibiModelRecord>();
    const out: CustomChibiModelRecord[] = [];

    for (const rec of doc.models) {
      const p = join(this.customDir, basename(rec.filename));
      try {
        const st = statSync(p);
        if (!st.isFile()) continue;
        const normalized = { ...rec, fileSizeBytes: st.size };
        byFile.set(basename(rec.filename), normalized);
        out.push(normalized);
      } catch {
        // ファイルが消されていたらスキップ
      }
    }

    // 手動配置された .gguf も自動検出する
    try {
      for (const entry of readdirSync(this.customDir)) {
        if (!entry.endsWith(".gguf") || byFile.has(entry)) continue;
        const p = join(this.customDir, entry);
        let st;
        try {
          st = statSync(p);
        } catch {
          continue;
        }
        if (!st.isFile() || st.size < 8 || st.size > MAX_GGUF_BYTES) continue;
        let modelId: string;
        try {
          modelId = normalizeCustomModelId(undefined, entry);
        } catch {
          continue;
        }
        if (RESERVED_IDS.has(modelId) || out.some((m) => m.modelId === modelId)) continue;
        const bytes = readFileSync(p);
        try {
          assertValidGguf(bytes, entry);
        } catch {
          continue;
        }
        out.push({
          modelId,
          name: entry.replace(/\.gguf$/i, ""),
          task: /yomi/i.test(entry) ? "yomi" : /asr/i.test(entry) ? "asr" : "tts",
          filename: entry,
          source: "local",
          sampleRate: 24_000,
          fileSizeBytes: st.size,
          sha256: sha256Hex(bytes),
          createdAt: st.mtime.toISOString(),
        });
      }
    } catch {
      // ignore
    }

    return out;
  }

  getCustomRecord(modelId: string): CustomChibiModelRecord | undefined {
    return this.listCustomRecords().find((r) => r.modelId === modelId);
  }

  readCustomBytes(modelId: string): { record: CustomChibiModelRecord; bytes: Uint8Array } {
    const record = this.getCustomRecord(modelId);
    if (!record) throw notFound("chibi_model", modelId);
    const bytes = new Uint8Array(readFileSync(this.customFilePath(record.filename)));
    return { record, bytes };
  }

  saveCustomModel(input: {
    id?: string;
    name: string;
    task: "tts" | "yomi" | "asr";
    filename: string;
    bytes: Uint8Array;
    source: "uploaded" | "url";
    sourceUrl?: string;
    voices?: string[];
    sampleRate?: number;
    yomiModelId?: string;
  }): CustomChibiModelRecord {
    assertValidGguf(input.bytes, input.filename);
    const sha256 = sha256Hex(input.bytes);
    const modelId = customModelIdFor(input.id, input.name, input.filename, sha256);
    if (RESERVED_IDS.has(modelId)) {
      throw conflict(`モデル ID "${modelId}" は公式プリセットで予約されています`);
    }
    const storedFilename = `${modelId}.gguf`;
    const filePath = this.customFilePath(storedFilename);
    // 手で置いたファイルは manifest にないので、実際の一覧とファイルの両方で確かめる
    if (this.getCustomRecord(modelId) || existsSync(filePath)) {
      throw conflict(`カスタムモデル "${modelId}" はすでに存在します`);
    }
    // ファイルを手で消したモデルの記録は、ここで片付ける
    const kept = this.readManifest().models.filter((m) => existsSync(join(this.customDir, basename(m.filename))));
    this.ensureDirs();
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, input.bytes, { mode: 0o600 });
    renameSync(tmp, filePath);

    const record: CustomChibiModelRecord = {
      modelId,
      name: input.name.trim() || modelId,
      task: input.task,
      filename: storedFilename,
      source: input.source,
      ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      ...(input.voices && input.voices.length > 0 ? { voices: input.voices } : {}),
      ...(input.sampleRate ? { sampleRate: input.sampleRate } : {}),
      ...(input.yomiModelId?.trim() ? { yomiModelId: input.yomiModelId.trim() } : {}),
      fileSizeBytes: input.bytes.byteLength,
      sha256,
      createdAt: new Date().toISOString(),
    };

    this.writeManifest({ version: 1, models: [...kept, record] });
    return record;
  }

  updateCustomModel(
    modelId: string,
    patch: { name?: string; voices?: string[]; yomiModelId?: string | null },
  ): CustomChibiModelRecord {
    const existing = this.getCustomRecord(modelId);
    if (!existing) throw notFound("chibi_model", modelId);
    const doc = this.readManifest();
    const idx = doc.models.findIndex((m) => m.modelId === modelId);
    const updated: CustomChibiModelRecord = {
      ...existing,
      ...(patch.name !== undefined && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.voices !== undefined ? { voices: patch.voices } : {}),
      ...(patch.yomiModelId !== undefined
        ? patch.yomiModelId
          ? { yomiModelId: patch.yomiModelId.trim() }
          : { yomiModelId: undefined }
        : {}),
    };
    const nextModels = [...doc.models];
    if (idx >= 0) nextModels[idx] = updated;
    else nextModels.push(updated);
    this.writeManifest({ version: 1, models: nextModels });
    return updated;
  }

  deleteCustomModel(modelId: string): void {
    const existing = this.getCustomRecord(modelId);
    if (!existing) throw notFound("chibi_model", modelId);
    const doc = this.readManifest();
    const nextModels = doc.models.filter((m) => m.modelId !== modelId);
    this.writeManifest({ version: 1, models: nextModels });
    try {
      rmSync(this.customFilePath(existing.filename), { force: true });
    } catch {
      // ignore
    }
  }

  /** 公式キャッシュの読み出し（sha256 一致時のみヒット） */
  readCachedFile(key: string, expectedSha256: string, expectedSize: number): Uint8Array | null {
    const safeKey = basename(key);
    const p = join(this.cacheDir, safeKey);
    try {
      const bytes = new Uint8Array(readFileSync(p));
      if (bytes.byteLength !== expectedSize) return null;
      if (sha256Hex(bytes) !== expectedSha256) return null;
      return bytes;
    } catch {
      return null;
    }
  }

  writeCachedFile(key: string, bytes: Uint8Array): void {
    mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    const safeKey = basename(key);
    const p = join(this.cacheDir, safeKey);
    const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, p);
  }

  toDescriptor(providerId: string, rec: CustomChibiModelRecord): VoiceModelDescriptor {
    return {
      id: `${providerId}/${rec.modelId}`,
      providerId,
      modelId: rec.modelId,
      name: rec.name,
      task: rec.task,
      source: rec.source,
      sampleRate: rec.sampleRate ?? (rec.task === "tts" ? 24_000 : rec.task === "asr" ? 16_000 : undefined),
      architecture: rec.task === "tts" ? "chibi-tts" : rec.task === "yomi" ? "chibi-yomi" : "chibi-asr",
      ...(rec.voices && rec.voices.length > 0 ? { voices: rec.voices } : {}),
      ...(rec.task === "tts" ? { options: ["speed"] } : {}),
      fileSizeBytes: rec.fileSizeBytes,
      sha256: rec.sha256,
      ...(rec.sourceUrl ? { sourceUrl: rec.sourceUrl } : {}),
      ...(rec.yomiModelId ? { yomiModelId: rec.yomiModelId } : {}),
      createdAt: rec.createdAt,
    };
  }
}
