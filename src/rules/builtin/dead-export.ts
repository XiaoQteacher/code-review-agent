import type { RawFinding, Rule, RuleContext } from "../../types/rules.js";

/**
 * 死导出：导出但全项目无人引用。
 * **只对引用分析真的跑过的符号报**（refsAnalyzed），避免预算耗尽时误报。
 * 动态引用 / barrel / 模板字符串会误判，故 fixability 标 manual，不做自动删除。
 */
export const deadExport: Rule = {
  meta: {
    id: "refactor/dead-export",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "maintainability",
    defaultSeverity: "low",
    autoFixable: false,
    maxPerInvocation: 3,
  },
  detect(ctx: RuleContext): RawFinding[] {
    const out: RawFinding[] = [];
    // 入口文件（index/main/app）里的导出是对外 API，不算死导出
    const entryLike = /(^|\/)(index|main|app|cli)\.[jt]sx?$/;
    const isTestFile = (p: string): boolean =>
      /(^|\/)tests?\//.test(p) || /\.(test|spec)\./.test(p) || /(^|\/)test_[^/]+$/.test(p) || /_test\.py$/.test(p);
    for (const s of ctx.facts.symbols) {
      if (!s.exported) continue;
      if (!s.refsAnalyzed) continue;
      if (s.callSites > 0) continue;
      if (entryLike.test(s.file)) continue;
      if (isTestFile(s.file)) continue;
      if (s.kind === "method" || s.kind === "interface" || s.kind === "type") continue;
      out.push({
        category: "maintainability",
        severity: "low",
        confidence: 0.75,
        file: s.file,
        range: s.range,
        evidence: [
          {
            kind: "cross-reference",
            source: `${s.file}:${s.range.start.line}`,
            quote: s.signature.slice(0, 160),
            note: `已导出但全项目引用分析未发现任何使用点（引用分析已覆盖该符号）`,
          },
        ],
        impact:
          s.kind === "constant" || s.kind === "variable"
            ? `导出的常量 ${s.name} 在全项目无任何读取点（引用分析已覆盖）：这段配置从未生效过，却被当作可用配置暴露`
            : `导出的 ${s.name} 在全项目无任何调用点（引用分析已覆盖）：这段代码从未被执行过，若它是清理/回调路径则从未接上`,
        fixability: "manual",
      });
    }
    return out;
  },
};
