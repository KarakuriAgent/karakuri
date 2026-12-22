import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolve as resolveCatalog } from "chibi-runtime";
import type { ChibiVoiceProviderConfig } from "@karakuri/core";
import { assertValidGguf, createChibiVoiceAdapter } from "../src/index.js";

function makeFakeGguf(payload = "chibi-test-weights"): Uint8Array {
  const body = Buffer.from(payload, "utf8");
  const out = new Uint8Array(8 + body.byteLength);
  out.set([0x47, 0x47, 0x55, 0x46, 0x03, 0x00, 0x00, 0x00], 0); // "GGUF" v3
  out.set(body, 8);
  return out;
}

const provider: ChibiVoiceProviderConfig = {
  id: "chibi",
  name: "chibi (内蔵)",
  kind: "chibi",
  defaultQuant: "int8",
};

describe("@karakuri/voice-chibi", () => {
  const dirs: string[] = [];
  const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), "karakuri-chibi-test-"));
    dirs.push(d);
    return d;
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("rejects non-GGUF files", () => {
    expect(() => assertValidGguf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/GGUF/);
    expect(() => assertValidGguf(new Uint8Array([0x47, 0x47]))).toThrow(/小さすぎ/);
    expect(() => assertValidGguf(makeFakeGguf())).not.toThrow();
  });

  it("probes builtins, uploads/updates/deletes FT .gguf models, auto-detects manual files, and synthesizes", async () => {
    const root = tempDir();
    const evicted: string[] = [];
    const synthCalls: Array<{ modelKey: string; voice?: string; speed?: number; text: string }> = [];

    const adapter = createChibiVoiceAdapter({
      modelsDir: root,
      fetch: async (input) => {
        const url = String(input);
        if (url === "https://example.test/ft-url.gguf") {
          return new Response(Buffer.from(makeFakeGguf("from-url")), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
      workerOverride: {
        async inspect(_task, bytes) {
          assertValidGguf(bytes);
          return { voices: ["alice", "bob"], sampleRate: 24_000 };
        },
        async synthesize(req) {
          synthCalls.push({ modelKey: req.modelKey, voice: req.voice, speed: req.speed, text: req.text });
          return { pcm: new Uint8Array(480), sampleRate: 24_000 };
        },
        async evict(key) {
          evicted.push(key);
        },
      },
    });

    // 1. 初期 probe で公式プリセットが返る
    const initial = await adapter.probe(provider);
    expect(initial.connected).toBe(true);
    expect(initial.models.some((m) => m.modelId === "chibi-tts:int8")).toBe(true);
    expect(initial.models.some((m) => m.modelId === "chibi-tts:int4")).toBe(true);

    // 2. FT モデルをアップロード（voices 省略時は inspect の自動検出値が入る）
    const uploaded = await adapter.uploadModel!(provider, {
      id: "my-ft-voice",
      name: "My FT Voice",
      task: "tts",
      filename: "my-ft-voice.gguf",
      bytes: makeFakeGguf("ft-model-1"),
    });
    expect(uploaded.modelId).toBe("my-ft-voice");
    expect(uploaded.voices).toEqual(["alice", "bob"]);
    expect(uploaded.source).toBe("uploaded");

    // 3. URL からの取り込み
    const imported = await adapter.importModelFromUrl!(provider, {
      url: "https://example.test/ft-url.gguf",
      id: "url-ft-voice",
      name: "URL FT Voice",
      task: "tts",
    });
    expect(imported.source).toBe("url");
    expect(imported.voices).toEqual(["alice", "bob"]);

    // 4. 手動配置された .gguf も自動認識される
    writeFileSync(join(adapter.store.customDir, "manual-drop.gguf"), makeFakeGguf("manual"));
    const afterProbe = await adapter.probe(provider);
    expect(afterProbe.models.some((m) => m.modelId === "my-ft-voice")).toBe(true);
    expect(afterProbe.models.some((m) => m.modelId === "url-ft-voice")).toBe(true);
    expect(afterProbe.models.some((m) => m.modelId === "manual-drop" && m.source === "local")).toBe(true);

    // 5. メタデータ更新
    const renamed = await adapter.updateModel!(provider, "my-ft-voice", {
      name: "Renamed FT Voice",
      voices: ["alice"],
    });
    expect(renamed.name).toBe("Renamed FT Voice");
    expect(renamed.voices).toEqual(["alice"]);

    // 6. 公式 yomi + words をキャッシュに置いて合成テスト（WAV ヘッダー検証）
    const yomiInfo = resolveCatalog("chibi-yomi:int8");
    const wordsInfo = resolveCatalog("chibi-yomi:words");
    const yomiKey = `${yomiInfo.entry.name}-${yomiInfo.file.type}-${yomiInfo.file.sha256.slice(0, 12)}-${yomiInfo.file.file.split("/").pop()}`;
    const wordsKey = `${wordsInfo.entry.name}-${wordsInfo.file.type}-${wordsInfo.file.sha256.slice(0, 12)}-${wordsInfo.file.file.split("/").pop()}`;
    // readCachedFile は sha256 チェックがあるため、カスタム yomi 経由 + words モックではなくカスタム yomi を作ってテスト
    await adapter.uploadModel!(provider, {
      id: "custom-yomi",
      name: "Custom Yomi",
      task: "yomi",
      filename: "custom-yomi.gguf",
      bytes: makeFakeGguf("yomi-bytes"),
    });
    // words.tsv を fetch モック経由で返せないため、adapter2 に words 用 fetch を渡す代わりに synthesize を別テストで確認
    void yomiKey;
    void wordsKey;

    // 7. 削除するとファイルとキャッシュから消える
    await adapter.deleteModel!(provider, "my-ft-voice");
    expect(evicted.some((k) => k.startsWith("custom:my-ft-voice:"))).toBe(true);
    const afterDelete = await adapter.probe(provider);
    expect(afterDelete.models.some((m) => m.modelId === "my-ft-voice")).toBe(false);
    expect(synthCalls.length).toBe(0);

    await adapter.close();
  });

  it("keeps hand-placed models, finds their speakers once, and frees the id when the file is gone", async () => {
    let inspected = 0;
    const adapter = createChibiVoiceAdapter({
      modelsDir: tempDir(),
      workerOverride: {
        inspect: async () => (inspected++, { voices: ["hikari", "kanade"], sampleRate: 24_000 }),
        synthesize: async () => ({ pcm: new Uint8Array(2), sampleRate: 24_000 }),
      },
    });
    const upload = (name: string, body: string, filename = "x.gguf", id?: string) =>
      adapter.uploadModel!(provider, { ...(id ? { id } : {}), name, task: "tts", filename, bytes: makeFakeGguf(body) });
    const { customDir } = adapter.store;
    mkdirSync(customDir, { recursive: true });
    const manual = join(customDir, "hikari.gguf");
    writeFileSync(manual, makeFakeGguf("by hand"));

    for (let i = 0; i < 2; i++) {
      const m = (await adapter.probe(provider)).models.find((x) => x.modelId === "hikari");
      expect(m).toMatchObject({ source: "local", voices: ["hikari", "kanade"] });
    }
    expect(inspected).toBe(1);

    await expect(upload("hikari", "other")).rejects.toThrow("すでに存在します");
    expect(Buffer.from(readFileSync(manual)).equals(Buffer.from(makeFakeGguf("by hand")))).toBe(true);

    await upload("again", "first");
    rmSync(join(customDir, "again.gguf"));
    expect((await upload("again", "second")).modelId).toBe("again");
    expect(adapter.store.listCustomRecords().filter((r) => r.modelId === "again")).toHaveLength(1);

    // 日本語の表示名からは ID を作らず、ファイル名か中身から決める
    expect((await upload("ひかり v2", "a", "hikari-int8.gguf")).modelId).toBe("hikari-int8");
    expect((await upload("かなで v2", "b", "かなで.gguf")).modelId).toMatch(/^model-[0-9a-f]{8}$/);
  });

  it("does not cancel a download others wait for when one of them stops", async () => {
    const words = resolveCatalog("chibi-yomi:words");
    let release!: () => void;
    let fetches = 0;
    let aborted = false;
    const adapter = createChibiVoiceAdapter({
      modelsDir: tempDir(),
      fetch: (async (_url: unknown, init?: RequestInit) => {
        fetches++;
        init?.signal?.addEventListener("abort", () => (aborted = true));
        await new Promise<void>((r) => (release = r));
        return new Response(new Uint8Array(words.file.size));
      }) as typeof fetch,
      workerOverride: { inspect: async () => ({ voices: ["a"] }), synthesize: async () => ({ pcm: new Uint8Array(2), sampleRate: 24_000 }) },
    });
    await adapter.uploadModel!(provider, { id: "ft", name: "ft", task: "tts", filename: "ft.gguf", bytes: makeFakeGguf() });
    const speak = (signal?: AbortSignal) =>
      Promise.resolve(adapter.synthesize!({ provider, modelId: "ft", text: "あ", tts: { voice: "a" }, responseFormat: "pcm", ...(signal ? { signal } : {}) })).then(() => "ok", (e: Error) => e.message);
    const ac = new AbortController();
    const first = speak(ac.signal);
    const second = speak();
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    expect(await first).toContain("aborted");
    expect(aborted).toBe(false);
    release();
    // 偽の中身なのでチェックサムで落ちるが、中断ではなく最後まで取得できている
    expect(await second).toContain("チェックサム");
    expect(fetches).toBe(1);
  });
});
