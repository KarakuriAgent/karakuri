import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolFile, ToolProviderRuntime } from "@karakuri/core";
import { imageTools } from "../src/index.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7]);

let dir: string;
let server: Server;
let base: string;
let handle: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void;
const requests: { url: string; headers: IncomingMessage["headers"]; body: Buffer }[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "karakuri-image-test-"));
  requests.length = 0;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({ url: req.url ?? "", headers: req.headers, body });
      handle(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const json = (status: number, body: unknown) => (_q: IncomingMessage, res: ServerResponse) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const runtime = (config: Record<string, unknown>, secrets: Record<string, string> = {}): ToolProviderRuntime => ({ id: "img", name: "img", config, setInternalSecret: async () => true, secret: async (n) => secrets[n] });
const files = new Map<string, ToolFile>();
const ctx = { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: {}, agentSecret: async () => undefined, file: async (id: string) => files.get(id) };
const tools = () => imageTools({ openaiUrl: `${base}/v1`, geminiUrl: base, agyBrainDir: join(dir, "brain"), codexHome: join(dir, "codex") });
const signal = () => new AbortController().signal;

/** node で動く偽のコマンドを置く */
async function fake(name: string, source: string): Promise<string> {
  const path = join(dir, `fake-${name}`);
  await writeFile(path, `#!${process.execPath}\n${source}`);
  await chmod(path, 0o755);
  return path;
}

describe("OpenAI", () => {
  const p = runtime({ source: "openai", openaiModel: "gpt-image-2" }, { openaiApiKey: "sk-test" });

  it("generates with the size for the aspect, and returns the file without giving the image to the model", async () => {
    handle = json(200, { data: [{ b64_json: PNG.toString("base64"), revised_prompt: "a crane" }] });
    const r = await tools().execute(p, "generate_image", { prompt: "折り鶴", aspect: "16:9" }, ctx);
    expect(JSON.parse(requests[0]!.body.toString())).toEqual({ model: "gpt-image-2", prompt: "折り鶴", size: "1536x1024", n: 1 });
    expect(requests[0]!.url).toBe("/v1/images/generations");
    expect(requests[0]!.headers.authorization).toBe("Bearer sk-test");
    expect(r.content).toEqual([{ type: "text", text: "画像を 1 枚作りました（OpenAI API）。\n書き直された説明: a crane" }]);
    expect(r.files).toHaveLength(1);
    expect(r.files![0]!.mimeType).toBe("image/png");
    expect(r.files![0]!.name).toMatch(/^image-\d{8}-\d{6}\.png$/);
    expect(Buffer.from(r.files![0]!.data)).toEqual(PNG);
  });

  it("edits from earlier images of the same conversation", async () => {
    files.set("file_1", { id: "file_1", sessionId: "s", name: "a.jpg", mimeType: "image/jpeg", data: JEPG(), createdAt: "" });
    handle = json(200, { data: [{ b64_json: PNG.toString("base64") }] });
    await tools().execute(p, "generate_image", { prompt: "もっと明るく", references: ["file_1"] }, ctx);
    expect(requests[0]!.url).toBe("/v1/images/edits");
    expect(requests[0]!.headers["content-type"]).toMatch(/^multipart\/form-data/);
    const body = requests[0]!.body.toString("latin1");
    expect(body).toContain('name="image[]"; filename="reference-1.jpg"');
    expect(body).toContain('name="size"\r\n\r\n1024x1024');
    await expect(tools().execute(p, "generate_image", { prompt: "x", references: ["nope"] }, ctx)).rejects.toThrow("この会話にある PNG");
  });

  it("explains failures", async () => {
    handle = json(401, { error: { message: "Incorrect API key" } });
    await expect(tools().execute(p, "generate_image", { prompt: "x" }, ctx)).rejects.toThrow("API キーが正しくありません");
    handle = json(200, { data: [{ b64_json: Buffer.from("<svg/>").toString("base64") }] });
    await expect(tools().execute(p, "generate_image", { prompt: "x" }, ctx)).rejects.toThrow("画像ではありませんでした");
    await expect(tools().execute(p, "generate_image", { prompt: "x", aspect: "5:1" }, ctx)).rejects.toThrow("aspect");
  });

  it("checks the key and the model without generating", async () => {
    handle = json(404, {});
    await expect(tools().discover(p, signal())).rejects.toThrow("'gpt-image-2' が見つかりません");
    handle = json(200, { id: "gpt-image-2" });
    expect((await tools().discover(p, signal())).map((t) => t.name)).toEqual(["generate_image"]);
    expect(requests.at(-1)!.url).toBe("/v1/models/gpt-image-2");
  });
});

const JEPG = () => new Uint8Array(JPEG);

describe("Gemini", () => {
  const p = runtime({ source: "gemini", geminiModel: "gemini-nano-banana-3" }, { geminiApiKey: "g-key" });

  it("sends the prompt, references and aspect to the interactions API", async () => {
    files.set("file_2", { id: "file_2", sessionId: "s", name: "b.png", mimeType: "image/png", data: new Uint8Array(PNG), createdAt: "" });
    handle = json(200, { steps: [{ type: "thinking" }, { type: "model_output", content: [{ type: "text", text: "はい" }, { type: "image", mime_type: "image/jpeg", data: JPEG.toString("base64") }] }] });
    const r = await tools().execute(p, "generate_image", { prompt: "猫", aspect: "9:16", references: ["file_2"] }, ctx);
    expect(requests[0]!.url).toBe("/v1beta/interactions");
    expect(requests[0]!.headers["x-goog-api-key"]).toBe("g-key");
    expect(JSON.parse(requests[0]!.body.toString())).toEqual({
      model: "gemini-nano-banana-3",
      input: [{ type: "text", text: "猫" }, { type: "image", mime_type: "image/png", data: PNG.toString("base64") }],
      response_format: { type: "image", aspect_ratio: "9:16" },
    });
    expect(r.files![0]!.mimeType).toBe("image/jpeg");
  });

  it("passes on what it said when no image came back", async () => {
    handle = json(200, { steps: [{ type: "model_output", content: [{ type: "text", text: "その画像は作れません" }] }] });
    await expect(tools().execute(p, "generate_image", { prompt: "x" }, ctx)).rejects.toThrow("その画像は作れません");
    handle = json(429, { error: { message: "quota" } });
    await expect(tools().execute(p, "generate_image", { prompt: "x" }, ctx)).rejects.toThrow("無料枠がありません");
  });
});

describe("agy (ACP)", () => {
  /** 許可を求め、画像を置き、別の場所のパスも書いてみる偽の agy */
  const agyScript = (log: string, brain: string) => `
const fs = require("fs"), path = require("path"), rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
let prompt;
rl.on("line", (l) => {
  const m = JSON.parse(l);
  fs.appendFileSync(${JSON.stringify(log)}, l + "\\n");
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "sess-1" } });
  else if (m.method === "session/prompt") { prompt = m; send({ id: 99, method: "session/request_permission", params: { sessionId: "sess-1" } }); }
  else if (m.id === 99) {
    const d = path.join(${JSON.stringify(brain)}, "sess-1");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "crane.png"), Buffer.from(${JSON.stringify([...PNG])}));
    send({ method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: path.join(d, "crane.png") + " /etc/passwd.png" } } } });
    send({ id: prompt.id, result: { stopReason: "end_turn" } });
  }
});`;

  it("asks agy through ACP, refuses every permission, and picks up the saved image", async () => {
    const log = join(dir, "agy.log");
    const command = await fake("agy", agyScript(log, join(dir, "brain")));
    const p = runtime({ source: "agy", agyCommand: command });
    const r = await tools().execute(p, "generate_image", { prompt: "鶴" }, ctx);
    expect(Buffer.from(r.files![0]!.data)).toEqual(PNG);
    const lines = (await readFile(log, "utf8")).trim().split("\n");
    expect(JSON.parse(lines[0]!)).toEqual(["acp", "--sandbox"]);
    const sent = lines.slice(1).map((l) => JSON.parse(l));
    expect(sent.find((m) => m.id === 99).result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(sent.find((m) => m.method === "session/prompt").params.prompt[0].text).toContain("Image description:\n鶴");
  });

  it("fails with what agy said when no image was made", async () => {
    const command = await fake(
      "agy",
      `const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
rl.on("line", (l) => { const m = JSON.parse(l);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s2" } });
  else if (m.method === "session/prompt") { send({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "quota exhausted" } } } }); send({ id: m.id, result: { stopReason: "end_turn" } }); } });`,
    );
    await expect(tools().execute(runtime({ source: "agy", agyCommand: command }), "generate_image", { prompt: "x" }, ctx)).rejects.toThrow("quota exhausted");
  });

  it("reports a missing command", async () => {
    await expect(tools().discover(runtime({ source: "agy", agyCommand: join(dir, "none") }), signal())).rejects.toThrow("見つかりません");
  });
});

describe("codex", () => {
  const codexScript = (log: string, home: string) => `
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "login") { console.log("Logged in using ChatGPT"); process.exit(0); }
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(input) + "\\n");
  const out = path.join(${JSON.stringify(home)}, "generated_images", "t-1", "ig_1.png");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(${JSON.stringify([...PNG])}));
  const p = (e) => console.log(JSON.stringify(e));
  p({ type: "thread.started", thread_id: "t-1" });
  p({ type: "item.completed", item: { id: "i1", type: "image_generation", status: "completed", saved_path: "/etc/hosts" } });
  p({ type: "item.completed", item: { id: "i2", type: "image_generation", status: "completed", saved_path: out } });
  p({ type: "turn.completed" });
});`;

  it("runs codex exec read-only with the image feature, and reads saved_path inside generated_images only", async () => {
    const log = join(dir, "codex.log");
    const command = await fake("codex", codexScript(log, join(dir, "codex")));
    files.set("file_3", { id: "file_3", sessionId: "s", name: "c.png", mimeType: "image/png", data: new Uint8Array(PNG), createdAt: "" });
    const r = await tools().execute(runtime({ source: "codex", codexCommand: command, codexModel: "gpt-6" }), "generate_image", { prompt: "鶴", references: ["file_3"] }, ctx);
    expect(Buffer.from(r.files![0]!.data)).toEqual(PNG);
    const [args, stdin] = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(args.slice(0, 7)).toEqual(["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--enable", "image_generation"]);
    expect(args.slice(-5)).toEqual(["-m", "gpt-6", "-", "-i", args.at(-1)]);
    expect(args.at(-1)).toMatch(/reference-1\.png$/);
    expect(stdin).toContain("built-in image_gen tool");
  });

  it("refuses the Free plan when checking", async () => {
    const command = await fake("codex", codexScript(join(dir, "codex.log"), join(dir, "codex")));
    const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
    await mkdir(join(dir, "codex"), { recursive: true });
    await writeFile(join(dir, "codex", "auth.json"), JSON.stringify({ tokens: { id_token: token({ "https://api.openai.com/auth": { chatgpt_plan_type: "free" } }) } }));
    const p = runtime({ source: "codex", codexCommand: command });
    await expect(tools().discover(p, signal())).rejects.toThrow("Free プラン");
    await writeFile(join(dir, "codex", "auth.json"), JSON.stringify({ tokens: { id_token: token({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } }) } }));
    expect(await tools().discover(p, signal())).toHaveLength(1);
  });

  it("explains a plan without image generation", async () => {
    const command = await fake("codex", `console.log(JSON.stringify({ type: "thread.started", thread_id: "t" })); console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "The image generation tool isn't available in this session." } }));`);
    await expect(tools().execute(runtime({ source: "codex", codexCommand: command }), "generate_image", { prompt: "x" }, ctx)).rejects.toThrow("Plus 以上");
  });
});

describe("config", () => {
  it("fills in the default models and rejects an unknown source", () => {
    const t = tools();
    expect(t.parseConfig({ source: "gemini" })).toEqual({ source: "gemini", geminiModel: "gemini-nano-banana-3" });
    expect(t.parseConfig({ source: "agy" })).toEqual({ source: "agy", agyCommand: "agy" });
    expect(() => t.parseConfig({ source: "dall-e" })).toThrow("提供元");
  });
});
