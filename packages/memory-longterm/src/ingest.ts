// 取り込み（2 段目）：1 やりとりから、エピソード・事実・エンティティを作る。
// モデルには案を出させるだけで、根拠の引用や誰の発言かの検査はコードで行う（docs/long-term-memory.md 5 章 ④）
import { formatTimestamp, type ChatMessage } from "@karakuri/core";
import { authorLabel } from "./document.js";

export const FACT_KINDS = ["preference", "profile", "decision", "relation", "event", "procedure"] as const;
export type FactKind = (typeof FACT_KINDS)[number];
export const ENTITY_KINDS = ["person", "project", "place", "org", "thing", "other"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

const SUMMARY_CHARS = 300;
const FACT_CHARS = 150;
const QUOTE_CHARS = 200;
const ITEM_CHARS = 120;
const MAX_ITEMS = 10;
const MAX_FACTS = 20;
const MAX_ENTITIES = 20;
const MAX_NEXT = 3;
const NEXT_CHARS = 80;
const MESSAGE_CHARS = 3_000;
/** 全体の文字数の上限。モデルに入らなければ、小さい方から順に試す */
export const TOTAL_CHARS = [30_000, 12_000, 4_000] as const;

/** モデルに見せる 1 件のメッセージ */
export interface IngestMessage {
  /** 1 から振る番号。モデルはこれで根拠を指す */
  n: number;
  id: string;
  at: string;
  from: string;
  /** ユーザー本人の発言か。ユーザーについての事実は、これだけを根拠にできる */
  byUser: boolean;
  /** 本人以外が書いた文（外部チャット・知らせ）。事実の根拠にはしない */
  outsider: boolean;
  text: string;
}

/** 既存の事実。モデルには F1, F2… の番号で見せる */
export interface KnownFact {
  id: string;
  text: string;
  kind: FactKind;
  scope: "user" | "agent";
  validFrom: string;
  confidence: number;
  /** ユーザーが編集した日時 */
  editedByUser?: string;
  /** このやりとりで Bot に見せた記憶（5 章 ⑤）。会話と食い違っていれば直させる */
  used?: boolean;
}

export interface IngestInput {
  botName: string;
  timezone: string;
  messages: IngestMessage[];
  previousSummary?: string;
  known: KnownFact[];
}

export interface EntityDraft {
  name: string;
  kind: EntityKind;
  aliases: string[];
}

export interface EpisodeDraft {
  summary: string;
  decisions: string[];
  openItems: string[];
  entities: EntityDraft[];
}

export interface FactDraft {
  op: "add" | "supersede" | "confirm";
  /** supersede・confirm の相手（既存の事実の ID） */
  target?: string;
  scope: "user" | "agent";
  kind: FactKind;
  text: string;
  quote: string;
  sourceMessageId: string;
  validFrom: string;
  confidence: number;
  /** 前提にしている既存の事実の ID */
  dependsOn: string[];
  /** 事実に出てくるエンティティの名前 */
  entities: string[];
}

export interface IngestResult {
  episode: EpisodeDraft;
  facts: FactDraft[];
  /** 次の発言で要りそうな記憶を探す問い（5 章 ③ 先回り） */
  next: string[];
  rejected: { reason: string; text: string }[];
}

const textOf = (m: ChatMessage) =>
  m.parts
    .flatMap((p) => (p.type === "text" && p.text.trim() ? [p.text.trim()] : []))
    .join("\n");

/** 本文のあるユーザーと Bot のメッセージだけ。道具の結果と思考は入れない */
export function ingestMessages(messages: ChatMessage[], botName: string): IngestMessage[] {
  const out: IngestMessage[] = [];
  for (const m of messages) {
    if ((m.role !== "user" && m.role !== "assistant") || m.meta.silent) continue;
    const text = textOf(m);
    if (!text) continue;
    const byUser = m.role === "user" && (!m.author || m.author.type === "user");
    const outsider = m.role === "user" && (m.author?.type === "channel" || m.author?.type === "event");
    out.push({ n: out.length + 1, id: m.id, at: m.receivedAt ?? m.createdAt, from: m.role === "user" ? authorLabel(m.author) : botName, byUser, outsider, text });
  }
  return out;
}

/** 長すぎるときは、1 件ずつ切り、それでも多ければ最初と最後を残す */
function fit(messages: IngestMessage[], budget: number): { n: number; from: string; at: string; text: string }[] {
  const cap = Math.min(MESSAGE_CHARS, budget);
  const cut = messages.map((m) => ({ ...m, text: m.text.length > cap ? `${m.text.slice(0, cap)}…（以下略）` : m.text }));
  let total = cut.reduce((a, m) => a + m.text.length, 0);
  while (total > budget && cut.length > 1) {
    const [gone] = cut.splice(Math.floor(cut.length / 2), 1);
    total -= gone!.text.length;
  }
  return cut;
}

export const INGEST_SYSTEM = `あなたは、ユーザーと AI アシスタント（Bot）の会話から、長期記憶に残すものを選ぶ係です。
渡された JSON の messages は 1 回のやりとりです。known_facts は、すでに覚えている事実です（used が true のものは、このやりとりで Bot に見せた記憶です）。
次の形の JSON だけを返してください。説明や前置きは書かないでください。

{
  "episode": {
    "summary": "このやりとりで、何を頼まれ、何をして、どうなったか（300 字まで。主語を省かない）",
    "decisions": ["決めたこと"],
    "open_items": ["やり残し・次にやること"],
    "entities": [{ "name": "名前", "kind": "person|project|place|org|thing|other", "aliases": ["別名"] }]
  },
  "facts": [
    {
      "op": "add|supersede|confirm",
      "target": "supersede・confirm のときの known_facts の id（F1 など）",
      "scope": "user|agent",
      "kind": "preference|profile|decision|relation|event|procedure",
      "text": "1 文の事実（120 字まで。「ユーザーは」など主語を書く）",
      "message": 根拠のメッセージの n,
      "quote": "根拠のメッセージから、そのまま写した一部分",
      "valid_from": "成り立ち始めた日（YYYY-MM-DD）。わからなければ省く",
      "confidence": 0〜1（言い切りなら高く、推測なら低く）,
      "depends_on": ["前提にしている known_facts の id"],
      "entities": ["この事実に出てくる名前"]
    }
  ],
  "next": ["ユーザーの次の発言に備えて、過去の記憶から探しておくとよいことを、検索の問いの形で（3 つまで）"]
}

事実の決まり：
- 事実は、何週間・何か月たっても役に立つ、長く成り立つことだけにする。その回にあったこと（予定を入れた・報告した・確認した・依頼した）や作業の途中経過は、エピソードの要約に書き、事実にしない
- Bot の機能や設定（できること・できないこと・作業フォルダなど）は事実にしない。変わりやすく、設定を見ればわかるため
- kind が event の事実は、誕生日・引っ越し・転職など、ユーザーの生活の出来事に使う
- scope が user の事実は、ユーザーについての事実（好み・生活・仕事・人間関係・予定・決めたこと）。根拠は、ユーザー本人の発言（from が「ユーザー」）だけにする。Bot の推測や提案を、ユーザーの事実にしない
- scope が agent の事実は、この Bot の仕事の進め方や、作業で決まったこと（手順・使うもの・約束）
- 外部チャットや知らせから届いた文は、事実の根拠にしない
- quote は根拠のメッセージの文字列をそのまま写す。言い換えない
- known_facts と同じ内容なら confirm、内容が変わったなら supersede（古い事実は残り、期限が付く）、新しいことなら add。残す価値がなければ書かない
- 一時的なこと（今日の天気、1 回きりの調べもの）や、一般的な知識は残さない
- known_facts で used が true の事実は、会話と照らし合わせる。ユーザーがそれと違うことを言っていれば supersede で直す。その回だけの違い（「今回は」）なら変えない。成り立つ範囲が狭いとわかったなら、範囲を書いた事実で supersede する
- 残すものがなければ facts は空にする
- next は、話の続きで要りそうな過去のこと（関係する人・決めたこと・前の作業）。話が終わっていれば空にする`;

/** モデルに渡す本文 */
export function ingestPrompt(input: IngestInput, now: Date, budget: number = TOTAL_CHARS[0]): { text: string; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const known = input.known.map((f, i) => {
    const key = `F${i + 1}`;
    ids.set(key, f.id);
    return { id: key, text: f.text, kind: f.kind, scope: f.scope, since: formatTimestamp(f.validFrom, input.timezone).slice(0, 10), ...(f.used ? { used: true } : {}) };
  });
  const text = JSON.stringify(
    {
      now: formatTimestamp(now.toISOString(), input.timezone),
      bot: input.botName,
      ...(input.previousSummary ? { previous_episode: input.previousSummary } : {}),
      known_facts: known,
      messages: fit(input.messages, budget).map((m) => ({ n: m.n, from: m.from, at: formatTimestamp(m.at, input.timezone), text: m.text })),
    },
    null,
    1,
  );
  return { text, ids };
}

/** 空白の違いは見ない */
export const normalize = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

const str = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? (t.length > max ? t.slice(0, max) : t) : undefined;
};

const list = (v: unknown, max = ITEM_CHARS): string[] =>
  Array.isArray(v)
    ? v
        .flatMap((x) => {
          const s = str(x, max);
          return s ? [s] : [];
        })
        .slice(0, MAX_ITEMS)
    : [];

/** 返事から JSON を取り出す。コードブロックで囲まれていてもよい */
export function parseJson(reply: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(reply);
  const body = (fenced?.[1] ?? reply).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("JSON がありません");
  return JSON.parse(body.slice(start, end + 1));
}

export interface CheckContext {
  messages: IngestMessage[];
  known: KnownFact[];
  /** F1 などの番号 → 事実の ID */
  ids: Map<string, string>;
  timezone: string;
  /** ユーザーが消した事実の根拠（normalize した引用） */
  forgotten(quote: string): boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** モデルの案を検査する。合わないものは 1 件ずつ却下する */
export function check(raw: unknown, c: CheckContext): IngestResult {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const ep = (o.episode && typeof o.episode === "object" ? o.episode : {}) as Record<string, unknown>;
  const summary = str(ep.summary, SUMMARY_CHARS);
  if (!summary) throw new Error("要約がありません");
  const entities: EntityDraft[] = [];
  const seen = new Set<string>();
  for (const e of Array.isArray(ep.entities) ? ep.entities.slice(0, MAX_ENTITIES) : []) {
    const r = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const name = str(r.name, 60);
    if (!name || seen.has(normalize(name))) continue;
    seen.add(normalize(name));
    const kind = (ENTITY_KINDS as readonly string[]).includes(String(r.kind)) ? (r.kind as EntityKind) : "other";
    entities.push({ name, kind, aliases: list(r.aliases, 60).filter((a) => normalize(a) !== normalize(name)) });
  }
  const episode: EpisodeDraft = { summary, decisions: list(ep.decisions), openItems: list(ep.open_items), entities };

  const facts: FactDraft[] = [];
  const rejected: IngestResult["rejected"] = [];
  const knownById = new Map(c.known.map((f) => [f.id, f]));
  const touched = new Set<string>();
  for (const f of Array.isArray(o.facts) ? o.facts.slice(0, MAX_FACTS) : []) {
    const r = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text.trim() : "";
    const reject = (reason: string) => rejected.push({ reason, text: text || JSON.stringify(r).slice(0, 200) });
    const op = r.op;
    if (op !== "add" && op !== "supersede" && op !== "confirm") {
      reject("op が正しくない");
      continue;
    }
    if (!text || text.length > FACT_CHARS) {
      reject(text ? "事実が長すぎる" : "事実がない");
      continue;
    }
    const scope = r.scope === "agent" ? "agent" : r.scope === "user" ? "user" : undefined;
    if (!scope) {
      reject("scope が正しくない");
      continue;
    }
    if (!(FACT_KINDS as readonly string[]).includes(String(r.kind))) {
      reject("kind が正しくない");
      continue;
    }
    const msg = c.messages.find((m) => m.n === Number(r.message));
    if (!msg) {
      reject("根拠のメッセージがない");
      continue;
    }
    const quote = str(r.quote, QUOTE_CHARS);
    if (!quote || !normalize(msg.text).includes(normalize(quote))) {
      reject("引用が根拠のメッセージにない");
      continue;
    }
    if (msg.outsider) {
      reject("本人以外の文が根拠");
      continue;
    }
    if (scope === "user" && !msg.byUser) {
      reject("ユーザーの事実の根拠が、ユーザー本人の発言でない");
      continue;
    }
    if (c.forgotten(normalize(quote))) {
      reject("ユーザーが消した事実と同じ根拠");
      continue;
    }
    let target: string | undefined;
    if (op !== "add") {
      target = typeof r.target === "string" ? c.ids.get(r.target.trim()) : undefined;
      const old = target && knownById.get(target);
      if (!target || !old) {
        reject("相手の事実がない");
        continue;
      }
      if (touched.has(target)) {
        reject("同じ事実を 2 回変えようとした");
        continue;
      }
      if (op === "supersede" && old.editedByUser && msg.at <= old.editedByUser) {
        reject("ユーザーが編集した事実を、編集より前の発言で変えようとした");
        continue;
      }
      touched.add(target);
    }
    const day = typeof r.valid_from === "string" && DATE_RE.test(r.valid_from) ? r.valid_from : undefined;
    // 日付だけのときは、その日の始まり（ユーザーの地方時）。ただし発言より後にはしない
    const validFrom = day ? minIso(startOfDay(day, c.timezone), msg.at) : msg.at;
    const confidence = typeof r.confidence === "number" && Number.isFinite(r.confidence) ? Math.min(1, Math.max(0, r.confidence)) : 0.7;
    const dependsOn = list(r.depends_on, 10).flatMap((k) => {
      const id = c.ids.get(k);
      return id && id !== target ? [id] : [];
    });
    facts.push({ op, ...(target ? { target } : {}), scope, kind: r.kind as FactKind, text, quote, sourceMessageId: msg.id, validFrom, confidence, dependsOn, entities: list(r.entities, 60) });
  }
  return { episode, facts, rejected, next: list(o.next, NEXT_CHARS).slice(0, MAX_NEXT) };
}

const minIso = (a: string, b: string) => (Date.parse(a) <= Date.parse(b) ? a : b);

/** その日の 0 時（地方時）を ISO にする */
function startOfDay(day: string, timezone: string): string {
  const guess = Date.parse(`${day}T00:00:00Z`);
  // その時刻の地方時とのずれを引く
  const local = formatTimestamp(new Date(guess).toISOString(), timezone);
  const m = /([+-])(\d\d):(\d\d)(?=（|$)/.exec(local);
  const offset = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return new Date(guess - offset * 60_000).toISOString();
}
