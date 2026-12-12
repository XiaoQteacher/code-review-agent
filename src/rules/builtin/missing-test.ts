import type { RawFinding, Rule, RuleContext } from "../../types/rules.js";

/** 测试缺失：有实现但找不到同名测试文件。生成测试属于 LLM 阶段，此处只报。 */
export const missingTest: Rule = {
  meta: {
    id: "quality/missing-test",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "maintainability",
    defaultSeverity: "medium",
    autoFixable: false,
    maxPerInvocation: 8,
  },
  detect(ctx: RuleContext): RawFinding[] {
    const out: RawFinding[] = [];
    const symbolsByFile = new Map<string, typeof ctx.facts.symbols>();
    for (const s of ctx.facts.symbols) {
      const list = symbolsByFile.get(s.file);
      if (list) list.push(s);
      else symbolsByFile.set(s.file, [s]);
    }
    for (const file of ctx.facts.tests.uncovered) {
      const symbols = symbolsByFile.get(file) ?? [];
      const exported = symbols.filter((s) => s.exported);
      // 只报有实际内容的实现文件
      if (exported.length === 0) continue;
      // 风险分级：复杂度高 / 体量大的无测试文件更危险，排在前面
      const symbols2 = symbols;
      const maxComplexity = Math.max(0, ...symbols2.map((s) => s.complexity));
      const fileLines = ctx.facts.files.find((f) => f.path === file)?.lines ?? 0;
      const risky = maxComplexity > 15 || fileLines > 300;
      out.push({
        category: "maintainability",
        severity: risky ? "high" : "medium",
        confidence: 0.8,
        file,
        range: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
        evidence: [
          {
            kind: "cross-reference",
            source: `${file}:1`,
            quote: exported.map((s) => s.signature).slice(0, 3).join(" | ").slice(0, 160),
            note: `该文件导出 ${exported.length} 个符号（最大圈复杂度 ${maxComplexity}，${fileLines} 行），但未找到对应测试文件`,
          },
        ],
        impact: `${file} 无测试覆盖：这 ${exported.length} 个导出符号的改动没有任何回归防线`,
        fixability: "manual",
      });
    }
    return out;
  },
};
