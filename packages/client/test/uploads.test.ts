import { describe, expect, it } from "vitest";
import { ApiError, type UploadInfo } from "../src/api";
import { createPluginBridge, PLUGIN_PROTOCOL } from "../src/plugin-bridge";
import { base64Source, bytesSource, UPLOAD_CHUNK_BYTES, uploadFile } from "../src/uploads";

/** 受け取り口のまね。届いた分を貯める */
function fakeServer(o: { failOnce?: "network" | "lostReply" } = {}) {
  const calls: string[] = [];
  let got = new Uint8Array(0);
  let size = 0;
  let fail = o.failOnce;
  const info = (): UploadInfo => ({ id: "upl_1", name: "f", mimeType: "x/y", size, received: got.length, done: got.length === size });
  const push = (c: Blob | Uint8Array) => {
    const b = c as Uint8Array;
    const next = new Uint8Array(got.length + b.length);
    next.set(got);
    next.set(b, got.length);
    got = next;
  };
  return {
    calls,
    data: () => got,
    api: {
      async beginUpload(q: { size: number; plugin?: string }, c: Blob | Uint8Array) {
        calls.push(`begin:${(c as Uint8Array).length}${q.plugin ? `:${q.plugin}` : ""}`);
        size = q.size;
        push(c);
        return info();
      },
      async appendUpload(_id: string, offset: number, c: Blob | Uint8Array) {
        calls.push(`append:${offset}:${(c as Uint8Array).length}`);
        if (fail === "network") {
          fail = undefined;
          throw new TypeError("Network request failed");
        }
        if (offset !== got.length) throw new ApiError(409, "conflict", "ずれ", { received: got.length });
        push(c);
        if (fail === "lostReply") {
          fail = undefined;
          throw new TypeError("Network request failed");
        }
        return info();
      },
    },
  };
}

const data = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);

describe("uploadFile", () => {
  it("4 MB 以下は 1 回で送る", async () => {
    const s = fakeServer();
    const r = await uploadFile(s.api, bytesSource(data(10), "a", "x/y"), { plugin: "code" });
    expect(r.done).toBe(true);
    expect(s.calls).toEqual(["begin:10:code"]);
  });

  it("大きいものは分けて送り、進み具合を知らせる", async () => {
    const s = fakeServer();
    const n = UPLOAD_CHUNK_BYTES * 2 + 5;
    const seen: number[] = [];
    await uploadFile(s.api, bytesSource(data(n), "a", "x/y"), { onProgress: (r) => seen.push(r) });
    expect(s.calls).toEqual([`begin:${UPLOAD_CHUNK_BYTES}`, `append:${UPLOAD_CHUNK_BYTES}:${UPLOAD_CHUNK_BYTES}`, `append:${UPLOAD_CHUNK_BYTES * 2}:5`]);
    expect(seen).toEqual([UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES * 2, n]);
    expect(s.data()).toEqual(data(n));
  });

  it("通信が切れたら送り直し、届いていたら続きから送る", async () => {
    for (const failOnce of ["network", "lostReply"] as const) {
      const s = fakeServer({ failOnce });
      const n = UPLOAD_CHUNK_BYTES * 2;
      await uploadFile(s.api, bytesSource(data(n), "a", "x/y"));
      expect(s.data()).toEqual(data(n));
    }
  });

  it("base64 から作る", () => {
    const src = base64Source("iVBORw==", "a.png", "image/png");
    expect(src.size).toBe(4);
    expect([...(src.slice(0, 4) as Uint8Array)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe("プラグインの画面からのファイル", () => {
  const host = () => {
    const posted: any[] = [];
    const sent: unknown[] = [];
    const bridge = createPluginBridge({
      pluginId: "code",
      placement: "sidebar",
      origin: "http://k.test",
      theme: () => "light",
      bots: () => [],
      navigate() {},
      toast() {},
      post: (m) => posted.push(m),
      request: () => Promise.reject(new Error("使わない")),
      openSocket: () => {
        throw new Error("使わない");
      },
      uploads: {
        beginUpload: async (o, c) => (sent.push(["begin", o, c.length]), { id: "upl_1", name: o.name, mimeType: o.mimeType, size: o.size, received: c.length, done: c.length === o.size }),
        appendUpload: async (id, offset, c, plugin) => (sent.push(["append", id, offset, c.length, plugin]), { id, name: "f", mimeType: "", size: 3, received: 3, done: true }),
      },
    });
    const ask = async (method: string, params: object) => {
      await bridge.handle({ protocol: PLUGIN_PROTOCOL, id: "r1", method, params });
      return posted.at(-1);
    };
    return { ask, sent };
  };

  it("送り先は、いつもそのプラグインにする", async () => {
    const { ask, sent } = host();
    expect(await ask("uploads.begin", { name: "a.txt", size: 3, mimeType: "text/plain", data: new Uint8Array([1]).buffer, plugin: "other" })).toMatchObject({ ok: true, result: { id: "upl_1", received: 1 } });
    expect(await ask("uploads.append", { id: "upl_1", offset: 1, data: new Uint8Array([2, 3]).buffer })).toMatchObject({ ok: true, result: { done: true } });
    expect(sent).toEqual([
      ["begin", { name: "a.txt", size: 3, mimeType: "text/plain", plugin: "code" }, 1],
      ["append", "upl_1", 1, 2, "code"],
    ]);
  });

  it("ArrayBuffer でないものや、大きすぎる 1 回分は断る", async () => {
    const { ask } = host();
    expect(await ask("uploads.begin", { name: "a", size: 1, data: "abc" })).toMatchObject({ ok: false });
    expect(await ask("uploads.begin", { name: "a", size: UPLOAD_CHUNK_BYTES + 1, data: new ArrayBuffer(UPLOAD_CHUNK_BYTES + 1) })).toMatchObject({ ok: false, error: expect.stringContaining("4 MB") });
  });
});
