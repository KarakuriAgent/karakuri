import type { AgentProfile, ModelConfig } from "./api";

export type ThinkingLevel = AgentProfile["thinkingLevel"];

const LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];
const LABELS: Record<ThinkingLevel, string> = { off: "オフ", minimal: "最小", low: "低", medium: "中", high: "高", xhigh: "最高" };

/** オン・オフだけで、深さは選べないモデル */
const onOffOnly = (m: ModelConfig) => m.thinking?.control === "toggle" || m.thinking?.control === "template";

/** そのモデルで選べる深さ。オン・オフだけのモデルでは high を「オン」とする */
export function thinkingOptions(model: ModelConfig | undefined): { value: ThinkingLevel; label: string }[] {
  if (!model?.reasoning) return [{ value: "off", label: LABELS.off }];
  if (onOffOnly(model)) return [{ value: "off", label: LABELS.off }, { value: "high", label: "オン" }];
  const levels = model.thinking?.levels;
  return LEVELS.filter((l) => levels?.[l] !== null).map((value) => ({ value, label: `${LABELS[value]}（${value}）` }));
}

/** 選べない深さなら、サーバーと同じく近いもの（まず深いほう）に寄せる */
export function closestLevel(model: ModelConfig | undefined, level: ThinkingLevel): ThinkingLevel {
  const values = thinkingOptions(model).map((o) => o.value);
  if (values.includes(level)) return level;
  const i = LEVELS.indexOf(level);
  return [...LEVELS.slice(i), ...LEVELS.slice(0, i).reverse()].find((l) => values.includes(l)) ?? "off";
}

export const thinkingLabel = (model: ModelConfig | undefined, level: ThinkingLevel) => (model && onOffOnly(model) && level !== "off" ? "オン" : LABELS[level]);
