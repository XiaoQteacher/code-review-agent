import type { Category, Finding, RuleHistory, Severity } from "../types/rules.js";

export const SEVERITY_WEIGHT: Record<Category, Record<Severity, number>> = {
  correctness: { critical: 10, high: 6, medium: 3, low: 1.5 },
  performance: { critical: 8, high: 4, medium: 2, low: 1 },
  security: { critical: 12, high: 7, medium: 3.5, low: 1.5 },
  maintainability: { critical: 4, high: 2.5, medium: 1.5, low: 0.8 },
};

const EVIDENCE_STRENGTH: Record<string, number> = {
  "call-path": 1.4,
  "convention-doc": 1.3,
  "cross-reference": 1.2,
  complexity: 1.1,
};

const FIXABILITY_FACTOR: Record<Finding["fixability"], number> = {
  safe: 1.2,
  "review-required": 1.0,
  manual: 0.8,
  none: 0.7,
};

/** 采纳率的收缩先验：α 越大越保守，冷启动新规则不会被误杀。 */
export const HISTORY_PRIOR_ALPHA = 8;

export function evidenceStrength(evidence: Finding["evidence"]): number {
  if (evidence.length === 0) return 0.5;
  let best = 0;
  for (const e of evidence) best = Math.max(best, EVIDENCE_STRENGTH[e.kind] ?? 1);
  const bonus = Math.min(0.2, (evidence.length - 1) * 0.05);
  return Math.min(1.5, Math.max(0.5, best + bonus));
}

export function historyFactor(history?: RuleHistory): number {
  if (!history) return 1;
  const accepted = history.accepted;
  const rejected = history.rejected;
  const p = (accepted + HISTORY_PRIOR_ALPHA * 0.5) / (accepted + rejected + HISTORY_PRIOR_ALPHA);
  return 0.7 + 0.6 * p;
}

export interface ScoreBreakdown {
  severityWeight: number;
  evidenceStrength: number;
  fixabilityFactor: number;
  historyFactor: number;
  /** v2 学习到的规则权重（[0.5, 1.5]）；只影响排序，不改变证据门槛 */
  weightFactor: number;
  total: number;
}

export function scoreFinding(
  finding: Finding,
  history?: RuleHistory,
  weight?: number,
): ScoreBreakdown {
  const severityWeight = SEVERITY_WEIGHT[finding.category][finding.severity];
  const ev = evidenceStrength(finding.evidence);
  const fx = FIXABILITY_FACTOR[finding.fixability];
  const hf = historyFactor(history);
  const wf = weight === undefined ? 1 : Math.min(1.5, Math.max(0.5, weight));
  const total = Math.round(severityWeight * ev * fx * hf * wf * 100) / 100;
  return {
    severityWeight,
    evidenceStrength: ev,
    fixabilityFactor: fx,
    historyFactor: hf,
    weightFactor: wf,
    total,
  };
}
