// 埋め込みと並べ直しの API（OpenAI 互換の /embeddings と、Cohere / Jina 互換の /rerank）。omlx を想定する
import { invalid } from "@karakuri/core";

export interface ClientConfig {
  /** 例：http://localhost:8000/v1 */
  baseUrl: string;
  apiKey?: string;
  embedModel: string;
  /** 空なら並べ直さない */
  rerankModel?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const ERROR_CHARS = 300;

async function post(c: ClientConfig, path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(c.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const res = await fetch(`${c.baseUrl.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`${path} が ${res.status} を返しました: ${(await res.text()).slice(0, ERROR_CHARS)}`);
  return res.json();
}

/** 長さ 1 にそろえたベクトル */
export function normalize(v: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(v);
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= n;
  return out;
}

export async function embed(c: ClientConfig, texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
  if (!texts.length) return [];
  const r = (await post(c, "/embeddings", { model: c.embedModel, input: texts }, signal)) as { data?: { index: number; embedding: number[] }[] };
  if (!Array.isArray(r.data) || r.data.length !== texts.length) throw new Error("埋め込みの応答の形が違います");
  return [...r.data].sort((a, b) => a.index - b.index).map((d) => normalize(d.embedding));
}

/** 文書ごとの関連の強さ（documents と同じ順） */
export async function rerank(c: ClientConfig, query: string, documents: string[], signal?: AbortSignal): Promise<number[]> {
  if (!c.rerankModel) throw invalid("並べ直しのモデルが設定されていません");
  if (!documents.length) return [];
  const r = (await post(c, "/rerank", { model: c.rerankModel, query, documents }, signal)) as { results?: { index: number; relevance_score: number }[] };
  if (!Array.isArray(r.results)) throw new Error("並べ直しの応答の形が違います");
  const scores = documents.map(() => Number.NEGATIVE_INFINITY);
  for (const x of r.results) if (x.index >= 0 && x.index < scores.length) scores[x.index] = x.relevance_score;
  return scores;
}
