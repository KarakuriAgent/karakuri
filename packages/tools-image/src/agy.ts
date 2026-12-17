// Antigravity CLI（agy）を ACP でつなぎ、中の画像生成を使う。Google アカウントの枠を使う
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalid, upstream } from "@karakuri/core";
import { instruction, str, type ImageEnv, type ImageSource } from "./common.js";
import { newImages, pathsIn, readInside } from "./files.js";
import { start, tail } from "./process.js";

const LABEL = "agy";

interface Rpc {
  call(method: string, params: unknown): Promise<any>;
  notify(method: string, params: unknown): void;
  /** エージェントが書いた文 */
  said(): string;
  close(): Promise<void>;
}

/** agy acp を起動する。許可を求められたら、すべて断る（画像を作る以外のことをさせない） */
function connect(command: string, cwd: string, env: ImageEnv, signal: AbortSignal): Rpc {
  const p = start(LABEL, command, ["acp", "--sandbox"], { cwd, extraPath: env.extraPath });
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  let next = 1;
  let text = "";
  let buf = "";
  let dead: Error | undefined;
  const send = (m: object) => p.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const fail = (e: Error) => {
    dead ??= e;
    for (const w of pending.values()) w.reject(dead);
    pending.clear();
  };
  const onAbort = () => fail(new Error("中断しました"));
  signal.addEventListener("abort", onAbort, { once: true });
  p.exited.then(
    (code) => fail(upstream(`${LABEL} が止まりました（終了コード ${code}）${p.stderr() ? `: ${tail(p.stderr())}` : ""}`)),
    (e: Error) => fail(e),
  );
  p.child.stdout.setEncoding("utf8");
  p.child.stdout.on("data", (d: string) => {
    const lines = (buf + d).split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.method && m.id !== undefined) {
        // 許可を求められたら断る。ファイルや端末は貸さない
        if (m.method === "session/request_permission") send({ id: m.id, result: { outcome: { outcome: "cancelled" } } });
        else send({ id: m.id, error: { code: -32601, message: "not supported" } });
      } else if (m.method === "session/update") {
        const u = m.params?.update;
        if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && text.length < 20_000) text += u.content.text;
      } else if (m.id !== undefined) {
        const w = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) w?.reject(upstream(`${LABEL} がエラーを返しました: ${str(m.error.message).slice(0, 300) || m.error.code}`));
        else w?.resolve(m.result);
      }
    }
  });
  return {
    call: (method, params) =>
      dead
        ? Promise.reject(dead)
        : new Promise((resolve, reject) => {
            const id = next++;
            pending.set(id, { resolve, reject });
            send({ id, method, params });
          }),
    notify: (method, params) => void (dead || send({ method, params })),
    said: () => text.trim(),
    close: async () => {
      signal.removeEventListener("abort", onAbort);
      p.child.kill("SIGTERM");
      await p.exited.catch(() => {});
    },
  };
}

const commandOf = (config: Record<string, unknown>) => str(config.agyCommand) || "agy";

async function initialize(rpc: Rpc): Promise<void> {
  const r = await rpc.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
  if (typeof r?.protocolVersion !== "number") throw upstream(`${LABEL} が ACP の応答を返しませんでした`);
}

export const agy: ImageSource = {
  id: "agy",
  label: "Antigravity CLI（agy）",
  fields: [
    { name: "agyCommand", label: "agy のコマンド", type: "text", hint: "空なら agy。見つからないときはフルパスで（例：/Users/you/.local/bin/agy）。先に agy にログインしておいてください" },
    { name: "agyModel", label: "モデル", type: "text", hint: "空なら agy の既定。画像を作る道具を呼ぶモデルで、画像のモデルではありません" },
  ],
  parseConfig: (raw) => ({ agyCommand: commandOf(raw), ...(str(raw.agyModel) ? { agyModel: str(raw.agyModel) } : {}) }),
  check: async (p, env, signal) => {
    const dir = await mkdtemp(join(tmpdir(), "karakuri-agy-"));
    const rpc = connect(commandOf(p.config), dir, env, signal);
    try {
      await initialize(rpc);
    } finally {
      await rpc.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  generate: async (p, req, env, signal) => {
    const dir = await mkdtemp(join(tmpdir(), "karakuri-agy-"));
    const rpc = connect(commandOf(p.config), dir, env, signal);
    const since = Date.now();
    try {
      await initialize(rpc);
      const session = await rpc.call("session/new", { cwd: dir, mcpServers: [] });
      const sessionId = str(session?.sessionId);
      if (!sessionId) throw upstream(`${LABEL} が会話を始められませんでした`);
      const model = str(p.config.agyModel);
      if (model) {
        await rpc.call("session/set_model", { sessionId, modelId: model }).catch((e: Error) => {
          throw invalid(`${LABEL} でモデル '${model}' を選べません（${e.message}）`);
        });
      }
      const cancel = () => rpc.notify("session/cancel", { sessionId });
      signal.addEventListener("abort", cancel, { once: true });
      let result: any;
      try {
        result = await rpc.call("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: instruction(req, "image generation tool (the image-generator subagent)") }, ...req.references.map((x) => ({ type: "image", mimeType: x.mimeType, data: Buffer.from(x.data).toString("base64") }))],
        });
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      // 会話ごとのフォルダに置かれる。返事に書かれたパスは、その中のものだけ信じる
      const root = join(env.agyBrainDir, sessionId);
      const paths = [...new Set([...(await newImages(root, since)), ...pathsIn(rpc.said(), root)])];
      const images = (await Promise.all(paths.map((x) => readInside(root, x)))).filter((x) => !!x);
      if (!images.length) {
        const said = rpc.said();
        const why = result?.stopReason && result.stopReason !== "end_turn" ? `（${result.stopReason}）` : "";
        throw upstream(`${LABEL} が画像を作りませんでした${why}${said ? `: ${tail(said)}` : ""}`);
      }
      return { images: images.slice(-1) };
    } finally {
      await rpc.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
};
