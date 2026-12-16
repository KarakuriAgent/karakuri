import type { ToolAction, ToolPolicy } from "./api";

export const ACTION_LABEL: Record<ToolAction, string> = { allow: "許可", auto: "自動（AI が判定）", ask: "承認が必要", deny: "禁止" };
const SHORT: Record<ToolAction, string> = { allow: "許可", auto: "自動", ask: "承認", deny: "禁止" };

export const describeAction = (p: ToolPolicy | undefined, fallback: ToolAction = "auto") => `${SHORT[p?.action ?? fallback]}${p?.rules.length ? "・条件あり" : ""}`;

export const describeRule = (r: ToolPolicy["rules"][number]) =>
  `${r.when.map((c) => `${c.arg || "?"} が ${c.values.filter((v) => v.trim()).join(" か ") || "?"}${c.op === "like" ? " の形" : ""}`).join("、かつ ")} なら${SHORT[r.action]}`;

/** 空の行を除く。書きかけの条件を黙って捨てると緩むことがあるので、例外にする */
export function cleanPolicies(all: Record<string, ToolPolicy>): Record<string, ToolPolicy> {
  return Object.fromEntries(
    Object.entries(all).map(([name, p]) => {
      const rules = p.rules.map((r) => ({ ...r, when: r.when.map((c) => ({ ...c, arg: c.arg.trim(), values: c.values.map((v) => v.trim()).filter(Boolean) })) }));
      if (rules.some((r) => r.when.some((c) => !c.arg || !c.values.length))) throw new Error(`「${name}」の条件に、引数の名前か値が入っていないものがあります`);
      return [name, { ...p, rules }];
    }),
  );
}
