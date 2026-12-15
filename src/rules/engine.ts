import crypto from "node:crypto";
import type {
  EvidenceKind,
  Finding,
  RawFinding,
  Rule,
  RuleContext,
  RuleHistory,
  Severity,
} from "../types/rules.js";
import { scoreFinding, type ScoreBreakdown } from "./scoring.js";

/** 各类别必须携带的证据。数组内为「或」关系，组间为「且」关系。 */
export const EVIDENCE_REQUIREMENTS: Record<Finding["category"], EvidenceKind[][]> = {
  correctness: [["call-path"]],
  performance: [["complexity"]],
  security: [["call-path"]],
  // 2026-12-15（T-13/H1）：complexity 纳入 —— 否则 long-function 这类纯度量规则被门槛整体吞掉且无提示
  maintainability: [["convention-doc", "cross-reference", "complexity"]],
};

export function meetsEvidenceGate(finding: RawFinding): boolean {
  const groups = EVIDENCE_REQUIREMENTS[finding.category];
  return groups.some((group) => group.some((kind) => finding.evidence.some((e) => e.kind === kind)));
}

export function findingId(ruleId: string, file: string, line: number, discriminator: string): string {
  const h = crypto
    .createHash("sha1")
    .update(`${ruleId}|${file}|${line}|${discriminator}`)
    .digest("hex")
    .slice(0, 10);
  return `${ruleId}@${file}:${line}#${h}`;
}

export interface ScanOptions {
  /** 单次输出上限 */
  limit: number;
  /** 规则白名单 */
  rules?: string[];
  /** 严重度下限 */
  minSeverity?: Severity;
  /** 单条规则最多贡献多少条发现，防止一条规则刷屏 */
  perRuleCap?: number;
  /** 规则历史（采纳率），参与打分 —— 必须在排序与截断之前生效 */
  historyOf?: (ruleId: string) => RuleHistory | undefined;
  /** v2 学习到的规则权重（只影响排序，不改变证据门槛） */
  weights?: Record<string, number>;
}

export interface ScoredFinding {
  finding: Finding;
  score: ScoreBreakdown;
}

export interface RuleRunStats {
  ruleId: string;
  produced: number;
  droppedByEvidence: number;
  droppedBySeverity: number;
  droppedByCap: number;
  /** 规则 detect 抛错时的错误信息（不再静默吞掉，与「0 条发现」区分） */
  error?: string;
}

export interface ScanResult {
  findings: ScoredFinding[];
  stats: RuleRunStats[];
  totalCandidates: number;
  droppedByEvidence: number;
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 3, high: 2, medium: 1, low: 0 };

function byScoreDesc(a: ScoredFinding, b: ScoredFinding): number {
  if (b.score.total !== a.score.total) return b.score.total - a.score.total;
  if (a.finding.file !== b.finding.file) return a.finding.file.localeCompare(b.finding.file);
  return a.finding.range.start.line - b.finding.range.start.line;
}

/**
 * 最终选取：严格按分数降序截断。
 *
 * 这里刻意不做「规则配额」重排 —— 任何把低分发现插到高分前面的规则，
 * 都会让「按影响排序」这句话变成谎言。要防单条规则刷屏，
 * 应该由规则自己限产（meta.maxPerInvocation），并在报告里显示规则分布，
 * 让「哪条规则在刷屏」成为可见事实，而不是靠偷偷重排掩盖。
 */
function selectTopScored(all: ScoredFinding[], limit: number): ScoredFinding[] {
  return all.slice(0, limit);
}

export function runRules(rules: Rule[], ctx: RuleContext, options: ScanOptions): ScanResult {
  const stats: RuleRunStats[] = [];
  const scored: ScoredFinding[] = [];
  const perRuleCap = options.perRuleCap ?? 5;
  const capByRule = new Map<string, number>();
  let droppedByEvidence = 0;
  let totalCandidates = 0;

  for (const rule of rules) {
    if (options.rules && options.rules.length > 0 && !options.rules.includes(rule.meta.id)) {
      continue;
    }
    const cap = rule.meta.maxPerInvocation ?? perRuleCap;
    capByRule.set(rule.meta.id, cap);

    let produced = 0;
    let droppedEvidence = 0;
    let droppedSeverity = 0;
    let raw: RawFinding[] = [];
    try {
      raw = rule.detect(ctx) ?? [];
    } catch (err) {
      // 规则异常必须可见：写 stderr 并入 stats.error，与「0 条发现」区分（T-13/M5）
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[rule-error] ${rule.meta.id}: ${message}\n`);
      stats.push({
        ruleId: rule.meta.id,
        produced: 0,
        droppedByEvidence: 0,
        droppedBySeverity: 0,
        droppedByCap: 0,
        error: message,
      });
      continue;
    }
    totalCandidates += raw.length;
    for (const r of raw) {
      produced++;
      if (!meetsEvidenceGate(r)) {
        droppedEvidence++;
        droppedByEvidence++;
        continue;
      }
      if (options.minSeverity && SEVERITY_ORDER[r.severity] < SEVERITY_ORDER[options.minSeverity]) {
        droppedSeverity++;
        continue;
      }
      const discriminator = r.evidence[0]?.source ?? r.impact;
      const finding: Finding = {
        id: findingId(rule.meta.id, r.file, r.range.start.line, discriminator),
        ruleId: rule.meta.id,
        ruleVersion: rule.meta.version,
        category: r.category,
        severity: r.severity,
        confidence: r.confidence,
        file: r.file,
        range: r.range,
        evidence: r.evidence,
        impact: r.impact,
        fixability: r.fixability,
      };
      // 打分时带上历史（采纳率），这样排序与截断都反映真实信号
      scored.push({
        finding,
        score: scoreFinding(finding, options.historyOf?.(rule.meta.id), options.weights?.[rule.meta.id]),
      });
    }
    stats.push({
      ruleId: rule.meta.id,
      produced,
      droppedByEvidence: droppedEvidence,
      droppedBySeverity: droppedSeverity,
      droppedByCap: 0,
    });
  }

  // 去重：同一规则 + 同一文件 + 同一行 + 同一证据出处，只保留一条
  const best = new Map<string, ScoredFinding>();
  for (const s of scored) {
    const prev = best.get(s.finding.id);
    if (!prev || s.score.total > prev.score.total) best.set(s.finding.id, s);
  }

  // 单规则封顶：先按分数排序再取前 cap 条 ——
  // 按 detect 输出顺序截断会把最高分的发现丢掉（注释曾经这么写过，实现没做到）
  const capped: ScoredFinding[] = [];
  const byRuleGroups = new Map<string, ScoredFinding[]>();
  for (const s of best.values()) {
    const group = byRuleGroups.get(s.finding.ruleId);
    if (group) group.push(s);
    else byRuleGroups.set(s.finding.ruleId, [s]);
  }
  for (const [ruleId, group] of byRuleGroups) {
    const cap = capByRule.get(ruleId) ?? perRuleCap;
    group.sort(byScoreDesc);
    capped.push(...group.slice(0, cap));
    const stat = stats.find((x) => x.ruleId === ruleId);
    if (stat) stat.droppedByCap += Math.max(0, group.length - cap);
  }

  const all = capped.sort(byScoreDesc);
  return {
    findings: selectTopScored(all, options.limit),
    stats,
    totalCandidates,
    droppedByEvidence,
  };
}
