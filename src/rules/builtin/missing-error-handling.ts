import type { Evidence, RawFinding, Rule, RuleContext } from "../../types/rules.js";
import { coveredByLinter } from "../../config.js";
import { readSourceLine } from "../../util/source.js";

/**
 * 缺少错误处理：await 未被 try 包裹、也没有 .catch。
 * **禁止自动补 catch** —— 自动补 catch 会掩盖真实异常，等于把 bug 引进代码。
 */
export const missingErrorHandling: Rule = {
  meta: {
    id: "correctness/missing-error-handling",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "correctness",
    defaultSeverity: "high",
    autoFixable: false,
    maxPerInvocation: 3,
  },
  detect(ctx: RuleContext): RawFinding[] {
    if (
      coveredByLinter(
        ctx.facts.linters,
        ["no-floating-promises", "@typescript-eslint/no-floating-promises", "promise/catch-or-return"],
      ) &&
      ctx.config.ruleOverrides[missingErrorHandling.meta.id] !== true
    ) {
      return [];
    }
    const out: RawFinding[] = [];
    const symbolsById = new Map(ctx.facts.symbols.map((s) => [s.id, s]));
    for (const site of ctx.facts.awaitSites) {
      if (site.insideTry) continue;
      const code = readSourceLine(ctx.root, site.file, site.line);
      if (code.includes(".catch(")) continue;
      const enclosing = site.enclosingSymbol ? symbolsById.get(site.enclosingSymbol) : undefined;
      // correctness 类必须有可达路径证据：谁会因这个未捕获的拒绝而炸
      const evidence: Evidence[] = [
        {
          kind: "call-path",
          source: enclosing
            ? `${site.file}:${enclosing.range.start.line}`
            : `${site.file}:${site.line}`,
          quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
          note: enclosing
            ? `该 await 在 ${enclosing.name} 内且无 try/catch：拒绝会一路冒泡到它的 ${enclosing.callSites} 个调用点`
            : `该 await 无 try/catch，拒绝会冒泡到调用方`,
        },
      ];
      out.push({
        category: "correctness",
        severity: "high",
        confidence: 0.8,
        file: site.file,
        range: { start: { line: site.line, column: 0 }, end: { line: site.line, column: 0 } },
        evidence,
        impact: `await ${site.expression} 未捕获拒绝：失败时异常抛给调用方${enclosing ? `（${enclosing.callSites} 个调用点）` : ""}，整个调用链随之中断`,
        fixability: "review-required",
      });
    }
    return out;
  },
};
