import { allowedThinkingLevels, closestThinkingLevel } from "@karakuri/core/types";
import type { AgentProfile, ModelConfig } from "./api";

export type ThinkingLevel = AgentProfile["thinkingLevel"];

const LABELS: Record<ThinkingLevel, string> = { off: "オフ", minimal: "最小", low: "低", medium: "中", high: "高", xhigh: "最高" };

/** オン・オフだけで、深さは選べないモデル */
const onOffOnly = (m: ModelConfig) => m.thinking?.control === "toggle" || m.thinking?.control === "template";

/** そのモデルで選べる深さ。オン・オフだけのモデルでは high を「オン」とする */
export function thinkingOptions(model: ModelConfig | undefined): { value: ThinkingLevel; label: string }[] {
  const levels = allowedThinkingLevels(model);
  if (!model?.reasoning) return [{ value: "off", label: LABELS.off }];
  if (onOffOnly(model)) return [{ value: "off", label: LABELS.off }, { value: "high", label: "オン" }];
  return levels.map((value) => ({ value, label: `${LABELS[value]}（${value}）` }));
}

/** 選べない深さなら、サーバーと同じく近いもの（まず深いほう）に寄せる */
export const closestLevel = (model: ModelConfig | undefined, level: ThinkingLevel): ThinkingLevel => closestThinkingLevel(model, level);

export const thinkingLabel = (model: ModelConfig | undefined, level: ThinkingLevel) => (model && onOffOnly(model) && level !== "off" ? "オン" : LABELS[level]);
