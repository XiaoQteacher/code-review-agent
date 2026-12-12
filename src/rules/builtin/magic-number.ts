import type { RawFinding, Rule, RuleContext } from "../../types/rules.js";
import { coveredByLinter } from "../../config.js";
import { readSourceLine } from "../../util/source.js";

/**
 * 魔法数字。
 *
 * 纪律（docs/DESIGN.md §4）：纯审美问题一律不报，每条发现都要说清具体后果。
 * 因此只报两种情况：
 * 1. 出现在条件/比较语境 —— 它是阈值，含义不自明会误导判断；
 * 2. 出现在语义量位置（timeout / interval / retry / limit 等）—— 单位与含义
 *    不自明会误导后来人（3600 是毫秒还是秒？）。
 * 布局数值（窗体尺寸、padding、字号）一律不报。
 */

/**
 * 语义位置判定：取「最后一个点分段」再按 camelCase / 下划线分词，
 * 逐词精确匹配 —— 子串匹配会把 calibrate 里的 rate、account 里的 count 当命中。
 */
const SEMANTIC_TOKENS = new Set([
  "timeout",
  "interval",
  "delay",
  "sleep",
  "after",
  "wait",
  "retry",
  "backoff",
  "duration",
  "second",
  "seconds",
  "millis",
  "millisecond",
  "threshold",
  "tolerance",
  "epsilon",
  "precision",
  "limit",
  "count",
  "stride",
  "step",
  "span",
  "factor",
  "ratio",
  "percent",
  "weight",
  "batch",
  "chunk",
  "page",
  "buffer",
  "capacity",
  "attempt",
  "attempts",
]);

/** 门槛谓词：改写层必须复用它 —— 规则不报的数值，改写层也绝不动。 */
export function magicNumberGates(lit: {
  inCondition?: boolean;
  contextName?: string;
}): boolean {
  return lit.inCondition === true || isSemanticPosition(lit.contextName);
}

export function isSemanticPosition(name: string | undefined): boolean {
  if (!name) return false;
  const last = name.split(".").pop() ?? name;
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-]+/)
    .filter(Boolean);
  return words.some((w) => SEMANTIC_TOKENS.has(w.toLowerCase()));
}

export const magicNumber: Rule = {
  meta: {
    id: "refactor/magic-number",
    version: "1.2.0",
    languages: ["ts", "tsx", "js", "jsx", "py"],
    category: "maintainability",
    defaultSeverity: "low",
    requires: ["ast-equivalence", "typecheck"],
    autoFixable: true,
    maxPerInvocation: 5,
  },
  detect(ctx: RuleContext): RawFinding[] {
    if (
      coveredByLinter(ctx.facts.linters, ["no-magic-numbers"]) &&
      ctx.config.ruleOverrides[magicNumber.meta.id] !== true
    ) {
      return [];
    }

    const out: RawFinding[] = [];
    for (const lit of ctx.facts.numericLiterals) {
      const threshold = lit.inCondition === true;
      const semantic = isSemanticPosition(lit.contextName);
      if (!magicNumberGates(lit)) continue;

      const reason = threshold
        ? "它出现在条件判断中作为阈值，含义不自明会误导判断"
        : `它出现在 ${lit.contextName} 的语义位置（时间/次数/容量类），单位与含义不自明会误导后来人`;
      const code = readSourceLine(ctx.root, lit.file, lit.line);
      out.push({
        category: "maintainability",
        severity: threshold ? "medium" : "low",
        confidence: 0.85,
        file: lit.file,
        range: { start: { line: lit.line, column: 0 }, end: { line: lit.line, column: 0 } },
        evidence: [
          {
            kind: "cross-reference",
            source: `${lit.file}:${lit.line}`,
            quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
            note: `未命名的数字字面量 ${lit.value}：${reason}`,
          },
        ],
        impact: `魔法数字 ${lit.value} 没有名字：${reason}`,
        fixability: "safe",
      });
    }
    return out;
  },
};
