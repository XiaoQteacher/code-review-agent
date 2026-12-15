import type { ScoredFinding } from "../rules/engine.js";

export interface RuleDelta {
  ruleId: string;
  before: number;
  after: number;
}

export interface CompareResult {
  verdict: "improved" | "regressed" | "no-change";
  before: number;
  after: number;
  perRule: RuleDelta[];
}

/**
 * before/after 快照对比（T-18/H9）：两侧必须来自同一口径 ——
 * allFindings（limit=200、无 baseline/行内/展示截断）。此前用截断后的 findings 对比，
 * 且 verdict 只有 improved/no-change，修复后几乎恒为 no-change。
 */
export function compareFindings(before: ScoredFinding[], after: ScoredFinding[]): CompareResult {
  const count = (set: ScoredFinding[], ruleId: string): number =>
    set.filter((s) => s.finding.ruleId === ruleId).length;
  const ruleIds = [...new Set([...before, ...after].map((s) => s.finding.ruleId))].sort();
  const perRule = ruleIds.map((ruleId) => ({
    ruleId,
    before: count(before, ruleId),
    after: count(after, ruleId),
  }));
  const verdict =
    after.length < before.length ? "improved" : after.length > before.length ? "regressed" : "no-change";
  return { verdict, before: before.length, after: after.length, perRule };
}
