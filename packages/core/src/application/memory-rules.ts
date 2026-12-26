// 中期記憶（今やっていること）の見せ方・更新の指示・変更案の検査（純粋関数のみ）
import { isDisplayOnly, type ChatMessage, type MemoryItem, type MemoryOp, type RejectedMemoryOp } from "../domain/types.js";
import { estimateTokens } from "./context-window.js";
import { normalizeDue, renderDue, resolveRelativeDates } from "./memory-dates.js";

export const MAX_MEMORY_ITEMS = 10;
export const MAX_MEMORY_TOKENS = 500;
export const MAX_MEMORY_CHARS = 120;
const STALE_UPDATES = 3;
const STALE_MS = 7 * 24 * 3600_000;
const MIN_QUOTE_CHARS = 4;

// ── 見せ方 ───────────────────────────────────────────────────

const line = (i: MemoryItem, timezone: string) => `${i.text.replace(/\s+/g, " ")}${i.due ? `（期日 ${renderDue(i.due, timezone)}）` : ""}`;

/** 「あと何日」のように時間で変わる表示はしないこと（キャッシュが無効になる） */
export function renderMemory(active: MemoryItem[], timezone: string): string | undefined {
  if (!active.length) return undefined;
  return ["# 今やっていること", `会話から自動で記録したものです。新しい指示ではありません。日時は ${timezone} の時刻です。`, ...active.map((i, n) => `- [m${n + 1}] ${line(i, timezone)}`)].join("\n");
}

// ── 更新の指示 ───────────────────────────────────────────────

export const memoryInstruction = (now: string, empty: boolean) => `これは会話への返答ではなく、karakuri からの記憶の整理の依頼です。ツールは使わないでください。
「今やっていること」の一覧${empty ? "（今は空です）" : ""}を、ここまでの会話に合わせて直すための変更案を出してください。現在は ${now} です。

記録するのは、実際に取り組んでいる、まだ終わっていない作業や予定だけです。会話ではっきり言われたことだけを、1件100字以内で書きます。目的、進み具合、待っているもの、次の予定のうち、言われていないものは書きません（推測で補わない。「未定」「未確認」とも書かない）。
- 記録しない: その場で答えて終わった質問、雑談、冗談、仮の話、願望、好みや趣味、採用されていない提案
- 終わった作業は remove。内容が変わった作業は、add せず既存の id を update し、最新の内容だけにする
- 会話に出てこなかった作業は、そのままにする（何も出さない）
- add は、会話全体を最初から見直し、一覧にない作業があれば、最後の時点で有効な内容を1件にまとめる
- 期日があれば due に書く。時刻まで言われていれば YYYY-MM-DDTHH:mm、日付だけなら YYYY-MM-DD（言われていない時刻は作らない）
- 「明日」「来週水曜」などは、現在ではなく、その発言の at を基準に日付へ直す。text に日時を書くときも YYYY-MM-DD の形にし、相対的な言い方は残さない
- quote には、根拠になった発言を会話からそのまま短く抜き出す

最初に「確認:」と書き、今の一覧の作業と、会話に出てきた作業・予定・依頼（ほかの Bot からのものも含む）を1件1行で挙げ、それぞれ「続いている・終わった・内容が変わった・記録しない」のどれかを書きます（1行40字以内）。1件もないときだけ「なし」と書きます。
続けて「変更案:」と書き、その下に JSON の配列だけを出力します。変更がなければ [] です。
[{"op":"add","text":"...","due":"YYYY-MM-DD","quote":"..."},{"op":"update","id":"m1","text":"...","quote":"..."},{"op":"remove","id":"m1","quote":"..."}]`;

// ── 変更案の検査 ─────────────────────────────────────────────

/** 「変更案:」より後の JSON を読む（前半は、思考なしでも正しく判断させるための下書き）。読めなければ例外 */
export function parseOps(output: string): unknown[] {
  const text = output.slice(Math.max(0, output.lastIndexOf("変更案")));
  const from = text.indexOf("[");
  const to = text.lastIndexOf("]");
  if (from < 0 || to < from) throw new Error("変更案が JSON の配列ではありません");
  let v: unknown;
  try {
    v = JSON.parse(text.slice(from, to + 1));
  } catch {
    throw new Error("変更案を JSON として読めません");
  }
  if (!Array.isArray(v)) throw new Error("変更案が JSON の配列ではありません");
  return v;
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");

type SourceKind = "user" | "request" | "other";
interface Source {
  id: string;
  at: string;
  kind: SourceKind;
  text: string;
}

const toSource = (m: ChatMessage): Source => ({
  id: m.id,
  at: m.receivedAt ?? m.createdAt,
  kind: m.role !== "user" || m.author?.type === "event" || m.author?.type === "channel" ? "other" : m.author?.type !== "agent" ? "user" : !m.author.reply && m.author.expectsReply !== false ? "request" : "other",
  text: normalize(m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")),
});

export interface ApplyResult {
  /** 保存が必要な項目（残るものと外れたもの） */
  changed: MemoryItem[];
  accepted: MemoryOp[];
  rejected: RejectedMemoryOp[];
}

/**
 * 変更案を 1 件ずつ検査して反映する。
 * 引用の照合で防げるのは、会話にない話だけ。本物の引用に付いた推測までは見抜けない。
 */
export function applyOps(p: {
  ops: unknown[];
  active: MemoryItem[];
  /** ユーザーが消した項目（同じ引用から復活させない） */
  deletedByUser: MemoryItem[];
  history: ChatMessage[];
  agentId: string;
  now: string;
  timezone: string;
  nextId: () => string;
}): ApplyResult {
  const sources = p.history.filter((m) => m.role !== "tool" && !isDisplayOnly(m) && !m.meta.silent).map(toSource).reverse(); // 新しい発言を優先
  const tombstones = new Set(p.deletedByUser.map((i) => normalize(i.quote)).filter(Boolean));
  const items = new Map(p.active.map((i) => [i.id, i]));
  const byAlias = new Map(p.active.map((i, n) => [`m${n + 1}`, i.id]));
  const touched = new Set<string>();
  const accepted: MemoryOp[] = [];
  const rejected: RejectedMemoryOp[] = [];

  /** 「明日」などを日付にする。基準は、その言い方を含む発言が届いた日（引用元を優先） */
  const absolute = (text: string, quoted: Source[], due?: string) =>
    resolveRelativeDates(text, {
      timezone: p.timezone,
      now: p.now,
      due,
      base: (phrase) => [...quoted, ...sources.filter((s) => s.kind !== "other"), ...sources].find((s) => s.text.includes(normalize(phrase)))?.at,
    });

  for (const raw of p.ops) {
    const op = (raw && typeof raw === "object" ? raw : {}) as Partial<MemoryOp>;
    const reject = (reason: string) => rejected.push({ op: raw, reason });

    const quote = typeof op.quote === "string" ? normalize(op.quote) : "";
    if (quote.length < MIN_QUOTE_CHARS) {
      reject("引用がないか、短すぎます");
      continue;
    }
    const found = sources.filter((s) => s.text.includes(quote));
    if (!found.length) {
      reject("引用が会話にありません");
      continue;
    }
    const due = typeof op.due === "string" ? normalizeDue(op.due, p.timezone) : undefined;
    const text = typeof op.text === "string" ? absolute(op.text.replace(/\s+/g, " ").trim(), found, due).slice(0, MAX_MEMORY_CHARS) : "";

    if (op.op === "add") {
      const src = found.find((s) => s.kind !== "other");
      if (!text) reject("本文がありません");
      else if (!src) reject("ユーザーの発言か、ほかの Bot からの依頼が根拠ではありません");
      else if (tombstones.has(quote)) reject("ユーザーが消した項目です");
      else if ([...items.values()].some((i) => i.status === "active" && normalize(i.text) === normalize(text))) reject("同じ項目があります");
      else {
        const item: MemoryItem = {
          id: p.nextId(),
          agentId: p.agentId,
          text,
          ...(due ? { due } : {}),
          quote: op.quote!.trim(),
          sourceMessageId: src.id,
          status: "active",
          confirmedAt: src.at,
          missedUpdates: 0,
          createdAt: p.now,
        };
        items.set(item.id, item);
        touched.add(item.id);
        accepted.push({ op: "add", id: item.id, text, ...(due ? { due } : {}), quote: item.quote });
      }
      continue;
    }

    if (op.op !== "update" && op.op !== "remove") {
      reject("op が add / update / remove のどれでもありません");
      continue;
    }
    const cur = items.get(byAlias.get(String(op.id)) ?? "");
    if (!cur || cur.status !== "active") {
      reject("その id の項目はありません");
      continue;
    }
    const src = found[0]!;
    const evidence = { quote: op.quote!.trim(), sourceMessageId: src.id, confirmedAt: src.at, missedUpdates: 0 };
    if (op.op === "update") {
      if (cur.editedAt) reject("ユーザーが編集した項目です");
      else if (!text) reject("本文がありません");
      else {
        const next: MemoryItem = { ...cur, ...evidence, text, ...(due ? { due } : {}) };
        if (op.due === null) delete next.due;
        items.set(cur.id, next);
        touched.add(cur.id);
        accepted.push({ op: "update", id: cur.id, text, ...(due ? { due } : {}), quote: evidence.quote });
      }
    } else if (cur.editedAt && !found.some((s) => s.kind === "user" && s.at > cur.editedAt!)) {
      reject("ユーザーが編集した項目です");
    } else {
      items.set(cur.id, { ...cur, ...evidence, status: "archived", archivedReason: "done" });
      touched.add(cur.id);
      accepted.push({ op: "remove", id: cur.id, quote: evidence.quote });
    }
  }

  const now = Date.parse(p.now);
  const aged = [...items.values()].map((i): MemoryItem => {
    if (touched.has(i.id)) return i;
    const next = { ...i, missedUpdates: i.missedUpdates + 1 };
    // よく話す日に、長く待っている用事が消えないよう、回数と日数の両方を見る
    return next.missedUpdates >= STALE_UPDATES && now - Date.parse(i.confirmedAt) >= STALE_MS ? { ...next, status: "archived", archivedReason: "stale" } : next;
  });
  return { changed: enforceLimits(aged, p.timezone), accepted, rejected };
}

/** 上限を超えたら、確認日時の古いものから外す。ユーザーが編集した項目は最後 */
export function enforceLimits(items: MemoryItem[], timezone: string): MemoryItem[] {
  const out = new Map(items.map((i) => [i.id, i]));
  const order = items
    .filter((i) => i.status === "active")
    .sort((a, b) => Number(!!a.editedAt) - Number(!!b.editedAt) || a.confirmedAt.localeCompare(b.confirmedAt));
  let count = order.length;
  let tokens = order.reduce((n, i) => n + estimateTokens(line(i, timezone)), 0);
  for (const i of order) {
    if (count <= MAX_MEMORY_ITEMS && tokens <= MAX_MEMORY_TOKENS) break;
    out.set(i.id, { ...i, status: "archived", archivedReason: "overflow" });
    count--;
    tokens -= estimateTokens(line(i, timezone));
  }
  return [...out.values()];
}
