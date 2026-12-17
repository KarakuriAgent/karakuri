// 夜の整理（6 段目）：似た事実の重複と矛盾、前提が終わった事実を見直し、ユーザー像（L4）を作り直す。
// モデルには案を出させるだけで、どの事実をどう変えてよいかはコードで確かめる（docs/long-term-memory.md 5 章 ⑥）
import { formatTimestamp } from "@karakuri/core";
import type { Fact } from "./store.js";

/** 重みが半分になるまでの日数。決めたことと手順は減らさない（5 章 ⑥ の表） */
const HALF_LIFE_DAYS: Record<string, number> = {
  episode: 30,
  event: 90,
  preference: 365,
  profile: 365,
  relation: 365,
};

/** 古さによる重み（0〜1）。最後に作った・確かめた・思い出した時から数える */
export function decay(kind: string, since: string, now: Date): number {
  const half = HALF_LIFE_DAYS[kind];
  if (!half) return 1;
  const days = Math.max(0, (now.getTime() - Date.parse(since)) / 86_400_000);
  return 0.5 ** (days / half);
}

/** 事実の重みを数え始める時 */
export const freshness = (f: Pick<Fact, "createdAt" | "confirmedAt" | "lastRecalledAt">) => [f.createdAt, f.confirmedAt, f.lastRecalledAt].filter((x): x is string => !!x).sort().at(-1)!;

const MAX_GROUP = 8;

export interface FactGroup {
  /** 見直す事実 */
  facts: Fact[];
  /** 前提にしていたが、もう成り立たない事実（見せるだけで、変えない） */
  ended: Fact[];
  /** 前に見直したものと同じか確かめる印 */
  key: string;
}

/**
 * 見直す組を作る。同じ持ち主（ユーザー、または同じ Bot）の、埋め込みが近い事実をまとめる。
 * 前提（dependsOn）の事実が終わったものは、その前提と並べて 1 組にする
 */
export async function groupFacts(current: Fact[], all: Map<string, Fact>, minCos: number): Promise<FactGroup[]> {
  const owner = (f: Fact) => (f.scope === "user" ? "user" : `agent:${f.agentId}`);
  const parent = new Map(current.map((f) => [f.id, f.id]));
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  for (let i = 0; i < current.length; i++) {
    // 事実が多いと全部の組み合わせを比べるのに時間がかかるので、ときどき他の処理に譲る
    if (i % 100 === 99) await new Promise((r) => setImmediate(r));
    for (let j = i + 1; j < current.length; j++) {
      const a = current[i]!;
      const b = current[j]!;
      if (owner(a) !== owner(b)) continue;
      let v = 0;
      for (let k = 0; k < a.vector.length; k++) v += a.vector[k]! * b.vector[k]!;
      if (v >= minCos) parent.set(find(a.id), find(b.id));
    }
  }
  const clusters = new Map<string, Fact[]>();
  for (const f of current) {
    const r = find(f.id);
    clusters.set(r, [...(clusters.get(r) ?? []), f]);
  }
  const groups: FactGroup[] = [];
  for (const facts of clusters.values()) {
    if (facts.length < 2) continue;
    const picked = facts.sort((a, b) => a.validFrom.localeCompare(b.validFrom) || a.id.localeCompare(b.id)).slice(-MAX_GROUP);
    groups.push({ facts: picked, ended: [], key: picked.map((f) => f.id).sort().join(",") });
  }
  for (const f of current) {
    const ended = f.dependsOn.map((id) => all.get(id)).filter((x): x is Fact => !!x && !!x.validUntil);
    if (ended.length) groups.push({ facts: [f], ended, key: `${f.id}<-${ended.map((e) => e.id).sort().join(",")}` });
  }
  return groups;
}

export const CONSOLIDATE_SYSTEM = `あなたは、AI アシスタントが覚えている事実を整理する係です。
渡された JSON の facts は、意味が近いので並べた事実です。ended_premises は、facts のどれかが前提にしていたが、もう成り立たなくなった事実です。
次の形の JSON だけを返してください。説明や前置きは書かないでください。

{
  "actions": [
    { "op": "merge", "keep": "F1", "drop": ["F2"] },
    { "op": "supersede", "old": "F1", "new": "F3" },
    { "op": "expire", "id": "F4" }
  ]
}

- merge：同じ意味の事実が重なっているとき、いちばんよく書けているものを keep に、ほかを drop にする
- supersede：両立しない事実があるとき、古い方（since が前）を old、新しい方を new にする。新しい方が正しいとは限らないと思うときは書かない
- expire：ended_premises が終わったために、もう成り立たない事実
- 違う内容の事実（別の好み、別の人のこと）はまとめない。迷ったら何もしない
- 何もしなくてよければ actions は空にする`;

export function consolidatePrompt(g: FactGroup, timezone: string): { text: string; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const day = (iso: string) => formatTimestamp(iso, timezone).slice(0, 10);
  const facts = g.facts.map((f, i) => {
    ids.set(`F${i + 1}`, f.id);
    return { id: `F${i + 1}`, text: f.text, kind: f.kind, since: day(f.validFrom), quote: f.quote };
  });
  const ended = g.ended.map((f) => ({ text: f.text, since: day(f.validFrom), until: day(f.validUntil!) }));
  return { text: JSON.stringify({ facts, ...(ended.length ? { ended_premises: ended } : {}) }, null, 1), ids };
}

export interface Retirement {
  id: string;
  validUntil: string;
  supersededBy?: string;
  reason: "merge" | "supersede" | "expire";
}

/** モデルの案を確かめる。合わないものは 1 件ずつ捨てる */
export function checkConsolidation(raw: unknown, g: FactGroup, ids: Map<string, string>, now: string): { retire: Retirement[]; rejected: string[] } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const byId = new Map(g.facts.map((f) => [f.id, f]));
  const fact = (key: unknown) => (typeof key === "string" ? byId.get(ids.get(key.trim()) ?? "") : undefined);
  const touched = new Set<string>();
  const retire: Retirement[] = [];
  const rejected: string[] = [];
  /** 残す側として使った事実。後から消されないようにする */
  const kept = new Set<string>();
  const canRetire = (f: Fact) => !touched.has(f.id) && !kept.has(f.id) && !f.editedByUser;
  for (const a of Array.isArray(o.actions) ? o.actions.slice(0, MAX_GROUP * 2) : []) {
    const r = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
    if (r.op === "merge") {
      const keep = fact(r.keep);
      const drops = (Array.isArray(r.drop) ? r.drop : []).map(fact).filter((f): f is Fact => !!f && f.id !== keep?.id);
      if (!keep || touched.has(keep.id) || !drops.length) {
        rejected.push(`merge: ${JSON.stringify(r).slice(0, 200)}`);
        continue;
      }
      kept.add(keep.id);
      for (const f of drops) {
        if (!canRetire(f)) {
          rejected.push(`merge: ${f.text}`);
          continue;
        }
        touched.add(f.id);
        retire.push({ id: f.id, validUntil: now, supersededBy: keep.id, reason: "merge" });
      }
    } else if (r.op === "supersede") {
      const old = fact(r.old);
      const neu = fact(r.new);
      // 新しい根拠の方を残す。ユーザーが編集した事実は、編集より後の事実でだけ置き換える
      if (!old || !neu || old.id === neu.id || touched.has(neu.id) || !(neu.validFrom > old.validFrom) || touched.has(old.id) || kept.has(old.id) || (old.editedByUser && !(neu.validFrom > old.editedByUser))) {
        rejected.push(`supersede: ${JSON.stringify(r).slice(0, 200)}`);
        continue;
      }
      kept.add(neu.id);
      touched.add(old.id);
      retire.push({ id: old.id, validUntil: neu.validFrom, supersededBy: neu.id, reason: "supersede" });
    } else if (r.op === "expire") {
      const f = fact(r.id);
      if (!f || !g.ended.length || !canRetire(f)) {
        rejected.push(`expire: ${JSON.stringify(r).slice(0, 200)}`);
        continue;
      }
      touched.add(f.id);
      retire.push({ id: f.id, validUntil: now, reason: "expire" });
    } else rejected.push(`op: ${JSON.stringify(r).slice(0, 200)}`);
  }
  return { retire, rejected };
}

const PROFILE_FACTS = 150;
export const PROFILE_CHARS = 1_500;

export const PROFILE_SYSTEM = `あなたは、AI アシスタントが覚えている、ユーザーについての事実から、ユーザー像をまとめる係です。
渡された facts だけを使い、1,500 字までの箇条書きにしてください。見出しは「仕事」「生活」「好み」「人間関係」「決めていること」のうち、当てはまる事実があるものだけを使い、事実のない見出しは書かないでください（「特になし」も書かない）。
事実にないことを推測で足さないでください。古い日付の出来事は、日付を添えてください。前置きや説明は書かず、まとめだけを返してください。`;

/** モデルに渡す本文と、使った事実の ID */
export function profilePrompt(facts: Fact[], timezone: string): { text: string; ids: string[] } {
  const day = (iso: string) => formatTimestamp(iso, timezone).slice(0, 10);
  const picked = [...facts].sort((a, b) => b.validFrom.localeCompare(a.validFrom) || a.id.localeCompare(b.id)).slice(0, PROFILE_FACTS);
  return { text: JSON.stringify({ facts: picked.map((f) => ({ text: f.text, kind: f.kind, since: day(f.validFrom) })) }, null, 1), ids: picked.map((f) => f.id) };
}

/** ユーザー像の元になった事実の印。変わっていなければ作り直さない */
export const profileKey = (facts: Fact[]) =>
  facts
    .map((f) => f.id)
    .sort()
    .join(",");
