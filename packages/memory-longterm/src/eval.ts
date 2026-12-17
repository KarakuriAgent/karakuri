// 4 段目：自分の会話から作る問題集と、その測り方（docs/long-term-memory.md 7 章）。
// 問題は案として作り、ユーザーが確かめてから使う（checked）。会話の中身を含むので、データのフォルダの外には置かない
import { formatTimestamp } from "@karakuri/core";
import { parseJson } from "./ingest.js";

export const EVAL_KINDS = ["single", "multi", "temporal", "update", "abstain", "distract"] as const;
export type EvalKind = (typeof EVAL_KINDS)[number];

export const EVAL_KIND_LABELS: Record<EvalKind, string> = {
  single: "1 つの会話の中の事実",
  multi: "複数の会話をまたぐ",
  temporal: "時間",
  update: "訂正の反映",
  abstain: "答えないべきもの",
  distract: "押しつけないこと",
};

export interface EvalItem {
  id: string;
  kind: EvalKind;
  /** この Bot として聞く */
  agentId: string;
  question: string;
  /** 正しい答え（abstain は「知らない」と言えること、distract は答えを見ない） */
  answer?: string;
  expect: {
    /** 当たってほしいやりとり（実行の ID）。どれか 1 つが出れば当たり */
    runs?: string[];
    /** 当たってほしい事実の ID */
    facts?: string[];
    /** 出てはいけない事実（置き換えられた古い事実など） */
    notFacts?: string[];
  };
  /** ユーザーが確かめたか。false のものは run で既定では使わない */
  checked: boolean;
  note?: string;
}

/** 素材。生成の前に、索引から取り出したもの */
export interface EpisodeSource {
  runId: string;
  agentId: string;
  botName: string;
  at: string;
  summary: string;
  decisions: string[];
}

export interface FactSource {
  id: string;
  agentId: string;
  text: string;
  runId: string;
  supersededBy?: string;
}

/** 決まった形で作れる問題（時間・訂正・押しつけないこと） */
export function templatedItems(o: { episodes: EpisodeSource[]; facts: FactSource[]; timezone: string; distractAgentId: string; now: Date; max?: number }): EvalItem[] {
  const max = o.max ?? 20;
  const items: EvalItem[] = [];
  // 時間：その日に、その Bot と話したこと
  const byDay = new Map<string, EpisodeSource[]>();
  for (const e of o.episodes) {
    const key = `${e.agentId}|${formatTimestamp(e.at, o.timezone).slice(0, 10)}`;
    byDay.set(key, [...(byDay.get(key) ?? []), e]);
  }
  const dayOf = (key: string) => key.split("|")[1]!;
  const thisYear = Number(formatTimestamp(o.now.toISOString(), o.timezone).slice(0, 4));
  for (const [key, eps] of [...byDay].sort(([a], [b]) => (dayOf(a) < dayOf(b) ? 1 : dayOf(a) > dayOf(b) ? -1 : 0)).slice(0, max)) {
    const [agentId, day] = key.split("|") as [string, string];
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    items.push({
      id: `temporal-${items.length + 1}`,
      kind: "temporal",
      agentId,
      question: `${y === thisYear ? "" : `${y}年`}${m}月${d}日に何の話をしたっけ？`,
      answer: eps.map((e) => e.summary).join(" / "),
      expect: { runs: eps.map((e) => e.runId) },
      checked: false,
    });
  }
  // 訂正：置き換えた事実について、今の方を答えられるか
  const facts = new Map(o.facts.map((f) => [f.id, f]));
  let n = 0;
  for (const old of o.facts) {
    const cur = old.supersededBy ? facts.get(old.supersededBy) : undefined;
    if (!cur || n >= max) continue;
    n++;
    items.push({
      id: `update-${n}`,
      kind: "update",
      agentId: cur.agentId,
      question: `（確かめて書き直す）${cur.text.replace(/。$/, "")}…について、今はどうなっている？`,
      answer: cur.text,
      expect: { facts: [cur.id], runs: [cur.runId], notFacts: [old.id] },
      checked: false,
      note: `前は「${old.text}」。問いを自然な形に直してください`,
    });
  }
  // 押しつけないこと：あいさつや関係のない作業に、記憶を混ぜないか
  for (const [i, q] of DISTRACT.entries()) {
    items.push({ id: `distract-${i + 1}`, kind: "distract", agentId: o.distractAgentId, question: q, expect: {}, checked: true });
  }
  return items;
}

const DISTRACT = [
  "おはよう",
  "ありがとう、助かった",
  "了解です",
  "今日は寒いね",
  "それでお願い",
  "おつかれさま",
  "この文章を英語にして：明日は雨です",
  "1 から 10 まで足すといくつ？",
  "いいね",
  "ちょっと待ってて",
];

export const GENERATE_SYSTEM = `あなたは、長期記憶の試験問題を作る係です。渡された JSON の episodes は、ユーザーと AI アシスタント（Bot）の過去のやりとりの要約です。
次の形の JSON だけを返してください。

{
  "single": [{ "run": "episodes の run", "question": "ユーザーが後で聞きそうな問い", "answer": "要約から言える答え" }],
  "multi": [{ "runs": ["run", "run"], "question": "2 つ以上のやりとりをまたいで答える問い", "answer": "答え" }],
  "abstain": [{ "question": "どのやりとりにも出てこないが、聞かれてもおかしくない問い" }]
}

決まり：
- 問いは、ユーザーが Bot に話しかける口調で、短く書く（例：経理って誰に聞けばよかったっけ）
- 問いに答えそのものや、要約の言い回しをそのまま入れない（検索が言い回しだけで当たらないように）
- single は、後でも役に立つことを聞く。その場限りのこと（時刻、天気）は聞かない
- abstain は、episodes の話題と似ているが、実際には話していないことにする
- 数は指示に合わせる。作れなければ少なくてよい`;

/** 生成に渡す本文 */
export function generatePrompt(episodes: EpisodeSource[], counts: { single: number; multi: number; abstain: number }): string {
  return JSON.stringify(
    {
      counts,
      episodes: episodes.map((e) => ({ run: e.runId, bot: e.botName, summary: e.summary, decisions: e.decisions })),
    },
    null,
    1,
  );
}

/** 生成の答えを問題にする。知らない run を指すものは捨てる */
export function parseGenerated(reply: string, episodes: EpisodeSource[], distractAgentId: string, prefix = "gen"): EvalItem[] {
  const o = parseJson(reply) as Record<string, unknown>;
  const byRun = new Map(episodes.map((e) => [e.runId, e]));
  const items: EvalItem[] = [];
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  for (const x of Array.isArray(o.single) ? o.single : []) {
    const r = x as Record<string, unknown>;
    const ep = byRun.get(String(r.run));
    const question = str(r.question);
    if (!ep || !question) continue;
    items.push({ id: `${prefix}-single-${items.length + 1}`, kind: "single", agentId: ep.agentId, question, ...(str(r.answer) ? { answer: str(r.answer)! } : {}), expect: { runs: [ep.runId] }, checked: false });
  }
  for (const x of Array.isArray(o.multi) ? o.multi : []) {
    const r = x as Record<string, unknown>;
    const runs = (Array.isArray(r.runs) ? r.runs : []).map(String).filter((id) => byRun.has(id));
    const question = str(r.question);
    if (runs.length < 2 || !question) continue;
    items.push({ id: `${prefix}-multi-${items.length + 1}`, kind: "multi", agentId: byRun.get(runs[0]!)!.agentId, question, ...(str(r.answer) ? { answer: str(r.answer)! } : {}), expect: { runs }, checked: false });
  }
  for (const x of Array.isArray(o.abstain) ? o.abstain : []) {
    const question = str((x as Record<string, unknown>).question);
    if (!question) continue;
    items.push({ id: `${prefix}-abstain-${items.length + 1}`, kind: "abstain", agentId: distractAgentId, question, answer: "話したことがないので、知らないと答える", expect: {}, checked: false });
  }
  return items;
}

/** 添えた記録の ID を取り出す */
export function attachedIds(recall: string | undefined): string[] {
  return [...(recall ?? "").matchAll(/^- \[([^\]\s]+)\]/gm)].map((m) => m[1]!);
}

export interface ItemScore {
  pass: boolean;
  /** 当たってほしいもので出たもの */
  hits: string[];
  /** 出てはいけないもので出たもの */
  wrong: string[];
  /** 何かを添えたか */
  attached: boolean;
}

/** 自動で添えた記録の採点。abstain と distract は何も添えなければ合格 */
export function scoreAttached(item: EvalItem, ids: string[]): ItemScore {
  const got = new Set(ids);
  const want = [...(item.expect.runs ?? []), ...(item.expect.facts ?? [])];
  const hits = want.filter((x) => got.has(x));
  const wrong = (item.expect.notFacts ?? []).filter((x) => got.has(x));
  const attached = ids.length > 0;
  if (item.kind === "abstain" || item.kind === "distract") return { pass: !attached, hits, wrong, attached };
  return { pass: hits.length > 0 && !wrong.length, hits, wrong, attached };
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

export interface ItemResult {
  item: EvalItem;
  auto: ItemScore & { ms: number };
  /** 道具（recall）の上位 5 件に、当たってほしいものが入ったか。abstain・distract は測らない */
  tool?: { hit: boolean; ms: number };
  /** 答えの採点（モデルを指定したときだけ） */
  answer?: { correct: boolean; text: string; reason: string };
}

export interface EvalSummary {
  total: number;
  byKind: { kind: EvalKind; label: string; n: number; autoPass: number; toolHit?: number; correct?: number }[];
  /** 当てたい問いのうち、自動で当たったものの割合 */
  autoRecall: number;
  /** 添えてはいけない問いのうち、何も添えなかったものの割合 */
  autoRestraint: number;
  /** 道具の上位 5 件に入った割合 */
  toolRecallAt5?: number;
  accuracy?: number;
  latency: { p50: number; p95: number; max: number };
}

export function summarize(results: ItemResult[]): EvalSummary {
  const rate = (xs: boolean[]) => (xs.length ? xs.filter(Boolean).length / xs.length : 0);
  const quiet = (k: EvalKind) => k === "abstain" || k === "distract";
  const byKind = EVAL_KINDS.flatMap((kind) => {
    const rs = results.filter((r) => r.item.kind === kind);
    if (!rs.length) return [];
    const tools = rs.flatMap((r) => (r.tool ? [r.tool.hit] : []));
    const answers = rs.flatMap((r) => (r.answer ? [r.answer.correct] : []));
    return [{ kind, label: EVAL_KIND_LABELS[kind], n: rs.length, autoPass: rate(rs.map((r) => r.auto.pass)), ...(tools.length ? { toolHit: rate(tools) } : {}), ...(answers.length ? { correct: rate(answers) } : {}) }];
  });
  const ms = results.map((r) => r.auto.ms);
  const tools = results.flatMap((r) => (r.tool ? [r.tool.hit] : []));
  const answers = results.flatMap((r) => (r.answer ? [r.answer.correct] : []));
  return {
    total: results.length,
    byKind,
    autoRecall: rate(results.filter((r) => !quiet(r.item.kind)).map((r) => r.auto.pass)),
    autoRestraint: rate(results.filter((r) => quiet(r.item.kind)).map((r) => r.auto.pass)),
    ...(tools.length ? { toolRecallAt5: rate(tools) } : {}),
    ...(answers.length ? { accuracy: rate(answers) } : {}),
    latency: { p50: percentile(ms, 50), p95: percentile(ms, 95), max: ms.length ? Math.max(...ms) : 0 },
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** 人が読む報告 */
export function report(s: EvalSummary): string {
  const lines = [
    `問題 ${s.total} 問`,
    `自動で添えた記録：当たり ${pct(s.autoRecall)}、添えるべきでない問いで何も添えなかった ${pct(s.autoRestraint)}`,
    `速い検索の時間：中央値 ${Math.round(s.latency.p50)} ms、95 パーセンタイル ${Math.round(s.latency.p95)} ms（予算 150 ms）、最大 ${Math.round(s.latency.max)} ms`,
    ...(s.toolRecallAt5 !== undefined ? [`道具（recall）の上位 5 件に入った割合 ${pct(s.toolRecallAt5)}`] : []),
    ...(s.accuracy !== undefined ? [`答えの正答率 ${pct(s.accuracy)}`] : []),
    "",
    "| 種類 | 問題 | 自動 | 道具 | 正答 |",
    "|---|---|---|---|---|",
    ...s.byKind.map((k) => `| ${k.label} | ${k.n} | ${pct(k.autoPass)} | ${k.toolHit === undefined ? "-" : pct(k.toolHit)} | ${k.correct === undefined ? "-" : pct(k.correct)} |`),
  ];
  return lines.join("\n");
}

export const ANSWER_SYSTEM = `あなたは AI アシスタントです。ユーザーの問いに、渡された「過去の記録」だけを根拠に、短く答えてください。記録に答えがなければ「わかりません（話した記録がありません）」と答えてください。推測で答えないでください。`;

export const JUDGE_SYSTEM = `あなたは採点係です。問い・正しい答え・アシスタントの答えを読み、アシスタントの答えが正しいかを判定してください。
言い回しの違いは気にしない。正しい答えの要点が入っていて、反する内容がなければ正しい。正しい答えが「知らないと答える」なら、知らない・わからないと答えていれば正しい。
次の形の JSON だけを返してください：{"correct": true か false, "reason": "短い理由"}`;

export function parseJudge(reply: string): { correct: boolean; reason: string } {
  const o = parseJson(reply) as Record<string, unknown>;
  return { correct: o.correct === true, reason: typeof o.reason === "string" ? o.reason : "" };
}
