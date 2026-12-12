import type { RawFinding, Rule, RuleContext } from "../../types/rules.js";
import { coveredByLinter } from "../../config.js";

const MAX_LINES = 80;
const MAX_COMPLEXITY = 15;

/** 长函数/高复杂度：只报证据，不做自动修复（拆分需要语义理解）。 */
export const longFunction: Rule = {
  meta: {
    id: "refactor/long-function",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "maintainability",
    defaultSeverity: "medium",
    autoFixable: false,
    maxPerInvocation: 3,
  },
  detect(ctx: RuleContext): RawFinding[] {
    if (
      coveredByLinter(ctx.facts.linters, ["complexity", "max-lines-per-function", "max-lines"]) &&
      ctx.config.ruleOverrides[longFunction.meta.id] !== true
    ) {
      return [];
    }
    const out: RawFinding[] = [];
    for (const s of ctx.facts.symbols) {
      if (s.complexity === 0) continue;
      const tooLong = s.lines > MAX_LINES;
      const tooComplex = s.complexity > MAX_COMPLEXITY;
      if (!tooLong && !tooComplex) continue;
      const causes: string[] = [];
      if (tooLong) causes.push(`体长 ${s.lines} 行（阈值 ${MAX_LINES}）`);
      if (tooComplex) causes.push(`圈复杂度 ${s.complexity}（阈值 ${MAX_COMPLEXITY}）`);
      out.push({
        category: "maintainability",
        severity: tooComplex ? "high" : "medium",
        confidence: 0.85,
        file: s.file,
        range: s.range,
        evidence: [
          {
            kind: "complexity",
            source: `${s.file}:${s.range.start.line}`,
            quote: s.signature.slice(0, 160),
            note: `${s.name} ${causes.join("，")}，被引用 ${s.callSites} 处`,
          },
        ],
        impact: `函数 ${s.name} ${causes.join("，")}：改动一处需通读全部分支才能确认影响面，回归风险随分支数增长`,
        fixability: "manual",
      });
    }
    return out;
  },
};
