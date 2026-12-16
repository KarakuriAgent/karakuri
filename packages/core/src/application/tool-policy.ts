// 道具の決まり（許可・自動判定・承認・禁止）の判定（純粋関数のみ）
import type { ToolAction, ToolCondition, ToolPolicy, ToolRule } from "../domain/types.js";
import type { ToolAssessment } from "../ports/index.js";

/** 右ほど厳しい */
const ORDER: ToolAction[] = ["allow", "auto", "ask", "deny"];
export const strictest = (actions: ToolAction[]): ToolAction => actions.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a));

/** undefined は「分からない」 */
type Tri = boolean | undefined;
const every = (xs: Tri[]): Tri => (xs.includes(false) ? false : xs.includes(undefined) ? undefined : true);
const some = (xs: Tri[]): Tri => (xs.includes(true) ? true : xs.includes(undefined) ? undefined : false);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 名前そのものの引数を優先し、なければ . で区切って入れ子をたどる */
function lookup(args: unknown, path: string): unknown {
  if (isRecord(args) && Object.hasOwn(args, path)) return args[path];
  return path.split(".").reduce<unknown>((v, key) => (isRecord(v) && Object.hasOwn(v, key) ? v[key] : undefined), args);
}

/** * だけを特別に扱う。正規表現は使わない（長い引数で終わらなくなることがあるため） */
function wildcard(pattern: string, s: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === s;
  const head = parts[0]!;
  const tail = parts.at(-1)!;
  if (s.length < head.length + tail.length || !s.startsWith(head) || !s.endsWith(tail)) return false;
  let at = head.length;
  const end = s.length - tail.length;
  for (const p of parts.slice(1, -1)) {
    const i = s.indexOf(p, at);
    if (i < 0 || i + p.length > end) return false;
    at = i + p.length;
  }
  return true;
}

const fold = (s: string) => s.normalize("NFKC").trim().toLowerCase();

/** loose: 表記の違いを無視し、配列はどれか 1 つでよい / strict: 完全に一致し、配列はすべて */
function matches(c: ToolCondition, args: unknown, loose: boolean): Tri {
  const one = (v: unknown): Tri => {
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return undefined;
    const s = loose ? fold(String(v)) : String(v);
    return c.values.some((raw) => {
      const want = loose ? fold(raw) : raw;
      return c.op === "like" ? wildcard(want, s) : want === s;
    });
  };
  const v = lookup(args, c.arg);
  if (!Array.isArray(v)) return one(v);
  if (!v.length) return undefined;
  return (loose ? some : every)(v.map(one));
}

function applies(r: ToolRule, args: unknown): Tri {
  const all = (loose: boolean) => every(r.when.map((c) => matches(c, args, loose)));
  if (r.action === "allow") return all(false);
  if (r.action !== "auto") return all(true);
  // 緩める側にも厳しくする側にもなるので、両方の比べ方がそろったときだけ決める
  const strict = all(false);
  return strict === all(true) ? strict : undefined;
}

/** ありうる結果のうち、一番厳しいもの。rules の順番では変わらない */
export function evaluatePolicy(policy: ToolPolicy, args: unknown): ToolAction {
  const hit: ToolAction[] = [];
  const unsure: ToolAction[] = [];
  for (const r of policy.rules) {
    const m = applies(r, args);
    if (m !== false) (m ? hit : unsure).push(r.action);
  }
  return strictest([hit.length ? strictest(hit) : policy.action, ...unsure]);
}

/** 宣言のない道具の既定（暫定） */
export const DEFAULT_TOOL_ACTION: ToolAction = "auto";

/** 共通の禁止は Bot の設定では破れない。それ以外は Bot の設定が優先する */
export function decideToolAction(p: { defaultAction?: ToolAction; common?: ToolPolicy; bot?: ToolPolicy }, args: unknown): ToolAction {
  const common = evaluatePolicy(p.common ?? { action: p.defaultAction ?? DEFAULT_TOOL_ACTION, rules: [] }, args);
  return common === "deny" || !p.bot ? common : evaluatePolicy(p.bot, args);
}

/** 決まりの結果に、道具の側の判断を重ねる */
export function applyAssessment(action: ToolAction, a: ToolAssessment | undefined): ToolAction {
  if (action === "deny" || !a) return action;
  if (a.atLeast) return strictest([action, a.atLeast]);
  return a.allow ? "allow" : action;
}
