import type { RawFinding, Rule, RuleContext } from "../../types/rules.js";

const MIN_BODY_LINES = 5;

/**
 * 重复代码：只报**归一化后完全一致**的函数体。
 * 模糊相似度（token 相似度）误伤率高，v0 不做 —— 宁可漏报，不可误报。
 * 需要语义理解才能安全提取，故不做自动修复。
 */
export const duplicateCode: Rule = {
  meta: {
    id: "refactor/duplicate-code",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "maintainability",
    defaultSeverity: "medium",
    autoFixable: false,
    maxPerInvocation: 3,
  },
  detect(ctx: RuleContext): RawFinding[] {
    const out: RawFinding[] = [];
    const byHash = new Map<string, typeof ctx.facts.symbols>();
    for (const s of ctx.facts.symbols) {
      if (!s.bodyHash || s.bodyHash.length === 0) continue;
      if ((s.bodyLines ?? 0) < MIN_BODY_LINES) continue;
      const list = byHash.get(s.bodyHash);
      if (list) list.push(s);
      else byHash.set(s.bodyHash, [s]);
    }
    for (const group of byHash.values()) {
      if (group.length < 2) continue;
      const [first, ...rest] = group;
      for (const s of rest) {
        out.push({
          category: "maintainability",
          severity: "medium",
          confidence: 0.85,
          file: s.file,
          range: s.range,
          evidence: [
            {
              kind: "cross-reference",
              source: `${first!.file}:${first!.range.start.line}`,
              quote: first!.signature.slice(0, 120),
              note: `${first!.name} 与 ${s.name} 的函数体（忽略空白后）完全一致`,
            },
            {
              kind: "cross-reference",
              source: `${s.file}:${s.range.start.line}`,
              quote: s.signature.slice(0, 120),
              note: `重复的另一处`,
            },
          ],
          impact: `函数 ${s.name} 与 ${first!.name}（${first!.file}:${first!.range.start.line}）函数体完全一致：修 bug 时只改一处，另一处会静默保持错误`,
          fixability: "review-required",
        });
      }
    }
    return out;
  },
};
