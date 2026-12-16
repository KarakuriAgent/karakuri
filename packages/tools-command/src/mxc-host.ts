// 囲いの中のコマンドを動かす子プロセス。Node が直接読むので、型を消すだけで動く書き方に限る
import { spawn, type MxcProcess } from "@microsoft/mxc-sdk/v1";
import type { Readable } from "node:stream";
import type { HostEvent, HostRequest, OutputStream } from "./sandbox.ts";

const running = new Map<number, MxcProcess>();
/** 始めている途中のもの。その間に届いた停止も取りこぼさない */
const starting = new Map<number, { killed: boolean }>();
let closing = false;

const send = (e: HostEvent, done?: () => void) => {
  if (process.connected) process.send!(e, () => done?.());
  else done?.();
};

/** 渡し終えるまで次を読まない。大量の出力でメモリーを使い切らないように */
function forward(id: number, stream: OutputStream, s: Readable): Promise<void> {
  s.setEncoding("utf8");
  s.on("data", (chunk: string) => {
    s.pause();
    send({ type: "output", id, stream, chunk }, () => s.resume());
  });
  return new Promise((resolve) => {
    s.once("end", resolve);
    s.once("close", resolve);
    s.once("error", () => resolve());
  });
}

async function start(id: number, request: Extract<HostRequest, { type: "start" }>["request"]): Promise<void> {
  const state = { killed: false };
  starting.set(id, state);
  let p: MxcProcess;
  try {
    p = await spawn(request);
  } catch (e) {
    starting.delete(id);
    return send({ type: "failed", id, message: (e as Error)?.message || String(e) });
  }
  running.set(id, p);
  starting.delete(id);
  const outputs = Promise.all([forward(id, "stdout", p.standardOutput!), forward(id, "stderr", p.standardError!)]);
  p.standardInput?.end();
  send({ type: "started", id });
  if (state.killed || closing) p.kill();
  try {
    const r = await p.wait();
    await outputs;
    send({ type: "exit", id, exitCode: r.exitCode, timedOut: r.timedOut });
  } catch (e) {
    send({ type: "failed", id, message: (e as Error)?.message || String(e) });
  } finally {
    running.delete(id);
  }
}

process.on("message", (m: HostRequest) => {
  if (m.type === "start") void start(m.id, m.request);
  else {
    running.get(m.id)?.kill();
    const s = starting.get(m.id);
    if (s) s.killed = true;
  }
});

process.on("disconnect", async () => {
  closing = true;
  while (running.size || starting.size) {
    for (const p of running.values()) p.kill();
    await Promise.race([Promise.allSettled([...running.values()].map((p) => p.wait())), new Promise((r) => setTimeout(r, 200))]);
    await new Promise((r) => setTimeout(r, 10));
  }
  process.exit(0);
});
