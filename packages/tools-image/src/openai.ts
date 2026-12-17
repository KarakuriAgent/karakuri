// OpenAI の Image API
import { invalid, upstream, type ToolProviderRuntime } from "@karakuri/core";
import { decode, EXTENSIONS, post, str, type Aspect, type ImageSource } from "./common.js";

const LABEL = "OpenAI";
export const OPENAI_MODEL = "gpt-image-2";

/** どのモデルでも使える大きさに寄せる */
const SIZES: Record<Aspect, string> = { "1:1": "1024x1024", "3:2": "1536x1024", "4:3": "1536x1024", "16:9": "1536x1024", "2:3": "1024x1536", "3:4": "1024x1536", "9:16": "1024x1536" };

async function key(p: ToolProviderRuntime): Promise<string> {
  const k = await p.secret("openaiApiKey");
  if (!k) throw invalid("OpenAI の API キーを設定してください");
  return k;
}

function failure(status: number, body: any): Error {
  const message = str(body?.error?.message).slice(0, 300);
  if (status === 401) return invalid("OpenAI の API キーが正しくありません");
  if (status === 403) return upstream(`OpenAI に断られました${message ? `: ${message}` : "。画像のモデルを使うには、組織の本人確認（Organization Verification）が必要です"}`);
  if (status === 429) return upstream(`OpenAI の回数か金額の上限に達しました${message ? `: ${message}` : ""}`);
  if (status === 400 && body?.error?.code === "moderation_blocked") return upstream("OpenAI の安全の決まりにより、この画像は作れませんでした。説明を変えてください");
  return upstream(`OpenAI がエラーを返しました（HTTP ${status}）${message ? `: ${message}` : ""}`);
}

export const openai: ImageSource = {
  id: "openai",
  label: "OpenAI API",
  fields: [
    { name: "openaiApiKey", label: "OpenAI の API キー", type: "secret", required: true, hint: "保存時に暗号化されます。使った分だけ料金がかかります" },
    { name: "openaiModel", label: "モデル", type: "text", hint: `空なら ${OPENAI_MODEL}` },
  ],
  parseConfig: (raw) => ({ openaiModel: str(raw.openaiModel) || OPENAI_MODEL }),
  // 料金のかからない、モデルの情報だけを読む
  check: async (p, env, signal) => {
    const model = str(p.config.openaiModel) || OPENAI_MODEL;
    let res: Response;
    try {
      res = await fetch(`${env.openaiUrl}/models/${encodeURIComponent(model)}`, { signal, redirect: "error", headers: { authorization: `Bearer ${await key(p)}` } });
    } catch (e) {
      signal.throwIfAborted();
      throw upstream(`OpenAI に接続できません（${(e as Error).message}）`);
    }
    if (res.status === 404) throw invalid(`モデル '${model}' が見つかりません`);
    if (!res.ok) throw failure(res.status, await res.json().catch(() => ({})));
  },
  generate: async (p, req, env, signal) => {
    const model = str(p.config.openaiModel) || OPENAI_MODEL;
    const auth = { authorization: `Bearer ${await key(p)}` };
    let r: { status: number; body: any };
    if (req.references.length) {
      const form = new FormData();
      form.set("model", model);
      form.set("prompt", req.prompt);
      form.set("size", SIZES[req.aspect]);
      req.references.forEach((x, i) => form.append("image[]", new Blob([new Uint8Array(x.data)], { type: x.mimeType }), `reference-${i + 1}.${EXTENSIONS[x.mimeType] ?? "png"}`));
      r = await post(LABEL, `${env.openaiUrl}/images/edits`, { method: "POST", signal, headers: auth, body: form });
    } else {
      r = await post(LABEL, `${env.openaiUrl}/images/generations`, {
        method: "POST",
        signal,
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ model, prompt: req.prompt, size: SIZES[req.aspect], n: 1 }),
      });
    }
    if (r.status < 200 || r.status >= 300) throw failure(r.status, r.body);
    const first = Array.isArray(r.body?.data) ? r.body.data[0] : undefined;
    const revised = str(first?.revised_prompt);
    return { images: [decode(LABEL, first?.b64_json)], ...(revised ? { note: `書き直された説明: ${revised}` } : {}) };
  },
};
