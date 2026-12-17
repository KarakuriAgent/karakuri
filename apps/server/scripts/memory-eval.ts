// 長期記憶の問題集を作り、測る（docs/long-term-memory.md 7 章）。
//   pnpm memory-eval generate --model <モデルの ID> [--runs 40] [--out <ファイル>]
//   pnpm memory-eval run [--in <ファイル>] [--all] [--answer-model <モデルの ID>] [--cosine 0.82] [--rerank-min 0.1]
// 本体の DB と索引は、そのまま使わずに写し（VACUUM INTO）を一時フォルダに作って使う。動いている karakuri には触らない。
// 問題集には会話の中身が入るので、既定ではデータのフォルダ（~/.karakuri）に置く
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { consoleLogger, defaultTimezone, modelCaller, randomIds, systemClock, toolSecretRef, type CallModel, type Stores, type ToolProviderRuntime } from "@karakuri/core";
import { PiAgentEngine } from "@karakuri/engine-pi";
import {
  ANSWER_SYSTEM,
  attachedIds,
  GENERATE_SYSTEM,
  generatePrompt,
  JUDGE_SYSTEM,
  longTermMemory,
  MemoryIndex,
  parseGenerated,
  parseJudge,
  report,
  scoreAttached,
  summarize,
  templatedItems,
  type EpisodeSource,
  type EvalItem,
  type ItemResult,
  type LongTermMemory,
} from "@karakuri/memory-longterm";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { loadStorage } from "../src/config.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    "answer-model": { type: "string" },
    runs: { type: "string", default: "40" },
    in: { type: "string" },
    out: { type: "string" },
    all: { type: "boolean", default: false },
    cosine: { type: "string" },
    "rerank-min": { type: "string" },
  },
});
const command = positionals[0];
if (command !== "generate" && command !== "run") {
  console.error("使い方: memory-eval generate --model <ID> [--runs 40] [--out FILE] | memory-eval run [--in FILE] [--all] [--answer-model <ID>] [--cosine N] [--rerank-min N]");
  process.exit(2);
}

const cfg = loadStorage();
const file = values.out ?? values.in ?? join(cfg.dataDir, "memory-eval.jsonl");
const logger = consoleLogger("warn");

/** 動いている DB に触らないよう、写しを作る */
function snapshot(): string {
  const dir = mkdtempSync(join(tmpdir(), "karakuri-eval-"));
  const copy = (from: string, to: string) => {
    const db = new DatabaseSync(from, { readOnly: true });
    db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
    db.close();
  };
  try {
    const mem = join(cfg.dataDir, "memory.db");
    if (!existsSync(mem)) throw new Error("memory.db がありません。先に長期記憶を登録して、索引を作ってください");
    copy(cfg.dbPath, join(dir, "karakuri.db"));
    copy(mem, join(dir, "memory.db"));
    return dir;
  } catch (e) {
    // 写しには会話がすべて入っているので、途中で失敗しても残さない
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

async function open(dir: string): Promise<{ stores: Stores; m: LongTermMemory; p: ToolProviderRuntime; call: CallModel; index: () => MemoryIndex }> {
  const stores = createSqliteStores(openDatabase(join(dir, "karakuri.db")), cfg.secretKey);
  const provider = (await stores.toolProviders.list()).find((x) => x.kind === "memory");
  if (!provider) throw new Error("長期記憶の提供元が登録されていません");
  const call = modelCaller({ stores, engine: new PiAgentEngine({ ids: randomIds }), ids: randomIds });
  // 取り込みはしない（写しに入っているものだけで測る）
  const tuning = { ...(values.cosine ? { cosine: Number(values.cosine) } : {}), ...(values["rerank-min"] ? { rerank: Number(values["rerank-min"]) } : {}) };
  const m = longTermMemory({ stores, dbPath: join(dir, "memory.db"), logger, clock: systemClock, origin: async () => undefined, subscribe: async function* () {}, tuning });
  const apiKey = await stores.secrets.get(toolSecretRef(provider.id, "apiKey"));
  const p: ToolProviderRuntime = { id: provider.id, name: provider.name, config: provider.config, secret: async (n) => (n === "apiKey" ? (apiKey ?? undefined) : undefined), setInternalSecret: async () => true };
  await m.driver.discover(p, AbortSignal.timeout(60_000));
  await m.idle();
  return { stores, m, p, call, index: () => new MemoryIndex(join(dir, "memory.db")) };
}

const readItems = (): EvalItem[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as EvalItem);

async function generate(dir: string) {
  if (!values.model) throw new Error("--model に、問題を作るモデルの ID を指定してください");
  const { stores, m, call, index } = await open(dir);
  const ix = index();
  const tz = (await stores.settings.get()).timezone ?? defaultTimezone();
  const names = new Map((await stores.agents.list()).map((a) => [a.id, a.name]));
  const chatAgent = (await stores.agents.list()).find((a) => a.kind === "chat")?.id ?? [...names.keys()][0]!;
  const episodes: EpisodeSource[] = [...ix.episodes()]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, Number(values.runs))
    .map((e) => ({ runId: e.runId, agentId: e.agentId, botName: names.get(e.agentId) ?? e.agentId, at: e.at, summary: e.summary, decisions: e.decisions }));
  if (!episodes.length) throw new Error("エピソードがありません。「記憶の整理に使うモデル」を設定して、取り込みが済んでから作ってください");
  const facts = [...ix.facts()].map((f) => ({ id: f.id, agentId: f.agentId, text: f.text, runId: f.sourceRunId, ...(f.supersededBy ? { supersededBy: f.supersededBy } : {}) }));
  const items = templatedItems({ episodes, facts, timezone: tz, distractAgentId: chatAgent, now: new Date() });
  const counts = { single: Math.ceil(episodes.length * 1.5), multi: Math.ceil(episodes.length / 3), abstain: 15 };
  console.error(`${episodes.length} 件のやりとりから問題を作っています…`);
  const r = await call({ modelId: values.model, purpose: "evl", sessionId: "memory_eval", system: GENERATE_SYSTEM, text: generatePrompt(episodes, counts), maxTokens: 16_000, signal: AbortSignal.timeout(600_000) });
  console.error(`答え：${r.text.length} 文字`);
  if (r.truncated) console.error("答えが途中で切れました。--runs を減らしてください");
  try {
    items.push(...parseGenerated(r.text, episodes, chatAgent));
  } catch (e) {
    const raw = `${file}.reply.txt`;
    writeFileSync(raw, r.text, { mode: 0o600 });
    throw new Error(`モデルの答えを読めませんでした（${(e as Error).message}）。答えは ${raw} にあります`);
  }
  writeFileSync(file, items.map((x) => JSON.stringify(x)).join("\n") + "\n", { mode: 0o600 });
  ix.close();
  await m.stop();
  console.log(`${items.length} 問を ${file} に書きました。中身を確かめて、使うものは "checked": true にしてください（問いを直してもかまいません）`);
}

async function run(dir: string) {
  const all = readItems();
  const items = values.all ? all : all.filter((x) => x.checked);
  if (!items.length) throw new Error(`確かめた問題（"checked": true）がありません。--all で全部を使えます`);
  const { stores, m, p, call } = await open(dir);
  // 自動で添えるのは、recall を選んでいる Bot だけ。写しの中で、聞く Bot に選ばせておく
  for (const id of new Set(items.map((x) => x.agentId))) {
    const a = await stores.agents.get(id);
    if (a) await stores.agents.upsert({ ...a, tools: [...a.tools.filter((t) => t.providerId !== p.id), { providerId: p.id, include: ["recall", "read_memory"] }] });
  }
  const results: ItemResult[] = [];
  for (const [i, item] of items.entries()) {
    // 今の会話に見えているやりとりを外さないよう、どの会話にも属さない場所から聞く
    const sessionId = `eval-${i}`;
    const t = performance.now();
    const recall = await m.turn.recall({ agentId: item.agentId, sessionId, text: item.question, signal: AbortSignal.timeout(5_000) });
    const ms = performance.now() - t;
    const r: ItemResult = { item, auto: { ...scoreAttached(item, attachedIds(recall)), ms } };
    let toolText = "";
    if (item.kind !== "abstain" && item.kind !== "distract") {
      const t2 = performance.now();
      const out = await m.driver.execute(p, "recall", { query: item.question, limit: 5 }, { runId: "eval", sessionId, callId: "c", agentId: item.agentId, settings: {}, agentSecret: async () => undefined });
      toolText = (out.content[0] as { text: string }).text;
      const ids = new Set([...toolText.matchAll(/^\d+\. \[([^\]\s]+)\]/gm)].map((x) => x[1]!));
      r.tool = { hit: (item.expect.runs ?? []).some((id) => ids.has(id)), ms: performance.now() - t2 };
    }
    if (values["answer-model"] && item.kind !== "distract" && item.answer) {
      const signal = AbortSignal.timeout(120_000);
      const context = [recall, toolText].filter(Boolean).join("\n\n") || "（過去の記録はありません）";
      const a = await call({ modelId: values["answer-model"], purpose: "evl", sessionId: "memory_eval_answer", system: ANSWER_SYSTEM, text: `過去の記録：\n${context}\n\n問い：${item.question}`, maxTokens: 1_000, signal });
      const j = await call({ modelId: values["answer-model"], purpose: "evl", sessionId: "memory_eval_judge", system: JUDGE_SYSTEM, text: JSON.stringify({ question: item.question, expected: item.answer, answer: a.text }), maxTokens: 500, signal });
      r.answer = { ...parseJudge(j.text), text: a.text };
    }
    results.push(r);
    process.stderr.write(`\r${i + 1}/${items.length}`);
  }
  process.stderr.write("\n");
  await m.stop();
  const summary = summarize(results);
  console.log(report(summary));
  const misses = results.filter((r) => !r.auto.pass || (r.answer && !r.answer.correct));
  if (misses.length) {
    console.log("\n外れた問題：");
    for (const r of misses) console.log(`- [${r.item.id}] ${r.item.question}${r.auto.pass ? "" : r.auto.attached && !r.auto.hits.length ? "（違う記録を添えた）" : r.auto.attached ? "（出てはいけない記録を添えた）" : "（添えなかった）"}${r.answer && !r.answer.correct ? ` 答え：${r.answer.text.slice(0, 80)}（${r.answer.reason}）` : ""}`);
  }
  const out = file.replace(/\.jsonl$/, "") + `-result-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(out, JSON.stringify({ summary, results }, null, 1), { mode: 0o600 });
  console.log(`\n詳しい結果：${out}`);
}

const dir = snapshot();
try {
  await (command === "generate" ? generate(dir) : run(dir));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
