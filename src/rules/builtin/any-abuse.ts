import type { RawFinding, Rule, RuleContext } from "../../types/rules.js";
import { coveredByLinter } from "../../config.js";
import { readSourceLine } from "../../util/source.js";

/** any 泛滥：只报证据。机械改成 unknown 只是把错误推给调用方，通常有害。 */
export const anyAbuse: Rule = {
  meta: {
    id: "type/any-abuse",
    version: "1.0.0",
    languages: ["ts", "tsx"],
    category: "maintainability",
    defaultSeverity: "medium",
    autoFixable: false,
    maxPerInvocation: 3,
  },
  detect(ctx: RuleContext): RawFinding[] {
    if (
      coveredByLinter(ctx.facts.linters, ["no-explicit-any", "@typescript-eslint/no-explicit-any"]) &&
      ctx.config.ruleOverrides[anyAbuse.meta.id] !== true
    ) {
      return [];
    }
    const out: RawFinding[] = [];
    const byFile = new Map<string, typeof ctx.facts.anyUsages>();
    for (const u of ctx.facts.anyUsages) {
      const list = byFile.get(u.file);
      if (list) list.push(u);
      else byFile.set(u.file, [u]);
    }
    for (const [file, usages] of byFile) {
      // 只报每文件最严重的几处，附上该文件的总数作为影响面
      for (const u of usages.slice(0, 3)) {
        const code = readSourceLine(ctx.root, file, u.line);
        out.push({
          category: "maintainability",
          severity: "medium",
          confidence: 0.9,
          file,
          range: { start: { line: u.line, column: 0 }, end: { line: u.line, column: 0 } },
          evidence: [
            {
              kind: "cross-reference",
              source: `${file}:${u.line}`,
              quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
              note: `此处类型为 any，本文件共 ${usages.length} 处 any`,
            },
          ],
          impact: `类型为 any（${u.contextName ?? "未命名"}）：类型检查在这一处失效，传错结构不会报错，错误推迟到运行时`,
          fixability: "review-required",
        });
      }
    }
    return out;
  },
};
