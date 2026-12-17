// Gemini API（Nano Banana）
import { invalid, upstream, type ToolProviderRuntime } from "@karakuri/core";
import { decode, post, str, type ImageSource, type Picture } from "./common.js";

const LABEL = "Gemini";
export const GEMINI_MODEL = "gemini-nano-banana-3";
const API_REVISION = "2026-05-20";

async function key(p: ToolProviderRuntime): Promise<string> {
  const k = await p.secret("geminiApiKey");
  if (!k) throw invalid("Gemini の API キーを設定してください");
  return k;
}

function failure(status: number, body: any): Error {
  const message = str(body?.error?.message).slice(0, 300);
  if (status === 400 && /api key/i.test(message)) return invalid("Gemini の API キーが正しくありません");
  if (status === 401 || status === 403) return invalid(`Gemini に断られました。API キーを確かめてください${message ? `: ${message}` : ""}`);
  if (status === 429) return upstream(`Gemini の回数の上限に達しました。画像の生成には、無料枠がありません${message ? `: ${message}` : ""}`);
  return upstream(`Gemini がエラーを返しました（HTTP ${status}）${message ? `: ${message}` : ""}`);
}

/** 応答の steps から画像を集める */
function images(body: any): Picture[] {
  const steps: any[] = Array.isArray(body?.steps) ? body.steps : [];
  const found = steps
    .filter((s) => s?.type === "model_output")
    .flatMap((s) => (Array.isArray(s.content) ? s.content : []))
    .filter((c: any) => c?.type === "image" && typeof c.data === "string");
  if (!found.length && typeof body?.output_image?.data === "string") found.push(body.output_image);
  return found.map((c: any) => decode(LABEL, c.data));
}

/** 画像の代わりに返ってきた文（断られた理由など） */
function said(body: any): string {
  const steps: any[] = Array.isArray(body?.steps) ? body.steps : [];
  return steps
    .filter((s) => s?.type === "model_output")
    .flatMap((s) => (Array.isArray(s.content) ? s.content : []))
    .flatMap((c: any) => (c?.type === "text" && typeof c.text === "string" ? [c.text] : []))
    .join("\n")
    .trim()
    .slice(0, 500);
}

export const gemini: ImageSource = {
  id: "gemini",
  label: "Gemini API",
  fields: [
    { name: "geminiApiKey", label: "Gemini の API キー", type: "secret", required: true, hint: "保存時に暗号化されます。Google AI Studio で作れます。画像には無料枠がなく、使った分だけ料金がかかります" },
    { name: "geminiModel", label: "モデル", type: "text", hint: `空なら ${GEMINI_MODEL}（Nano Banana 3）` },
  ],
  parseConfig: (raw) => ({ geminiModel: str(raw.geminiModel) || GEMINI_MODEL }),
  check: async (p, env, signal) => {
    const model = str(p.config.geminiModel) || GEMINI_MODEL;
    let res: Response;
    try {
      res = await fetch(`${env.geminiUrl}/v1beta/models/${encodeURIComponent(model)}`, { signal, redirect: "error", headers: { "x-goog-api-key": await key(p) } });
    } catch (e) {
      signal.throwIfAborted();
      throw upstream(`Gemini に接続できません（${(e as Error).message}）`);
    }
    if (res.status === 404) throw invalid(`モデル '${model}' が見つかりません`);
    if (!res.ok) throw failure(res.status, await res.json().catch(() => ({})));
  },
  generate: async (p, req, env, signal) => {
    const model = str(p.config.geminiModel) || GEMINI_MODEL;
    const r = await post(LABEL, `${env.geminiUrl}/v1beta/interactions`, {
      method: "POST",
      signal,
      headers: { "x-goog-api-key": await key(p), "content-type": "application/json", "api-revision": API_REVISION },
      body: JSON.stringify({
        model,
        input: [{ type: "text", text: req.prompt }, ...req.references.map((x) => ({ type: "image", mime_type: x.mimeType, data: Buffer.from(x.data).toString("base64") }))],
        response_format: { type: "image", aspect_ratio: req.aspect },
      }),
    });
    if (r.status < 200 || r.status >= 300) throw failure(r.status, r.body);
    const out = images(r.body);
    if (!out.length) {
      const text = said(r.body);
      throw upstream(`Gemini が画像を返しませんでした${text ? `: ${text}` : ""}`);
    }
    return { images: out.slice(0, 1) };
  },
};
