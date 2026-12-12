import type { Range } from "./facts.js";
import type { ProjectFacts } from "./facts.js";
import type { ReviewConfig } from "../config.js";

export type Category = "correctness" | "performance" | "security" | "maintainability";
export type Severity = "critical" | "high" | "medium" | "low";

/** 证据种类：每条发现必须携带足够强度的证据，填不满即被丢弃。 */
export type EvidenceKind = "call-path" | "complexity" | "convention-doc" | "cross-reference";

export interface Evidence {
  kind: EvidenceKind;
  /** file:line 或 文档路径:行号 */
  source: string;
  quote: string;
  note: string;
}

export type Fixability = "safe" | "review-required" | "manual" | "none";

export interface RuleHistory {
  proposed: number;
  accepted: number;
  rejected: number;
  lastAcceptedAt?: string;
}

export interface Finding {
  id: string;
  ruleId: string;
  ruleVersion: string;
  category: Category;
  severity: Severity;
  /** 0–1 */
  confidence: number;
  file: string;
  range: Range;
  evidence: Evidence[];
  /** 一句话后果（人话） */
  impact: string;
  fixability: Fixability;
  patchId?: string;
  history?: RuleHistory;
}

export type VerifyKind = "typecheck" | "test" | "api-diff" | "ast-equivalence";

export interface RuleMeta {
  id: string;
  version: string;
  languages: string[];
  category: Category;
  defaultSeverity: Severity;
  /** 声明改写需要哪些验证，由框架统一执行；规则自己不判定成败。 */
  requires?: VerifyKind[];
  /** true 表示该规则的 diff 可被框架校验等价性 */
  autoFixable: boolean;
  /** 单次扫描该规则最多贡献多少条发现，防止一条规则刷屏 */
  maxPerInvocation?: number;
}

export interface RuleContext {
  facts: ProjectFacts;
  root: string;
  config: ReviewConfig;
}

export interface Edit {
  file: string;
  /** 绝对字符偏移 */
  start: number;
  end: number;
  newText: string;
  note: string;
}

export interface RawFinding {
  category: Category;
  severity: Severity;
  confidence: number;
  file: string;
  range: Range;
  evidence: Evidence[];
  impact: string;
  fixability: Fixability;
  /** 可选的确定性改法 */
  edits?: Edit[];
}

export interface Rule {
  meta: RuleMeta;
  detect(ctx: RuleContext): RawFinding[];
}
