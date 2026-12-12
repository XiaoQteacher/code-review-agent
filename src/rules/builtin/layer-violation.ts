import type { Evidence, RawFinding, Rule, RuleContext } from "../../types/rules.js";
import { readSourceLine } from "../../util/source.js";

interface LayerEdgeRule {
  upper: string;
  lower: string;
  source: string;
  quote: string;
}

function resolveLayerRules(ctx: RuleContext): LayerEdgeRule[] {
  const out: LayerEdgeRule[] = [];
  const layerByName = new Map(ctx.config.layers.map((l) => [l.name, l.dir]));
  for (const rule of ctx.config.layerRules) {
    const [upperName, lowerName] = rule.split(">");
    if (!upperName || !lowerName) continue;
    const upper = layerByName.get(upperName);
    const lower = layerByName.get(lowerName);
    if (!upper || !lower) continue;
    out.push({
      upper,
      lower,
      source: ".reviewrc",
      quote: `layerRules: "${rule}"`,
    });
  }
  for (const c of ctx.facts.conventions) {
    if (c.clause.type !== "forbid-layer-edge") continue;
    out.push({
      upper: c.clause.upper,
      lower: c.clause.lower,
      source: c.line > 0 ? `${c.source}:${c.line}` : c.source,
      quote: c.quote,
    });
  }
  return out;
}

export const layerViolation: Rule = {
  meta: {
    id: "structure/layer-violation",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "maintainability",
    defaultSeverity: "high",
    autoFixable: false,
  },
  detect(ctx: RuleContext): RawFinding[] {
    const out: RawFinding[] = [];
    const { facts, root } = ctx;
    const layerRules = resolveLayerRules(ctx);
    if (layerRules.length === 0) return out;

    for (const rule of layerRules) {
      for (const edge of facts.modules) {
        if (edge.to === edge.specifier) continue;
        if (!edge.file.startsWith(rule.upper + "/") && edge.file !== rule.upper) continue;
        if (!edge.to.startsWith(rule.lower + "/") && edge.to !== rule.lower) continue;
        const evidence: Evidence[] = [
          {
            kind: "convention-doc",
            source: rule.source,
            quote: rule.quote,
            note: "项目显式声明的层次约束",
          },
        ];
        const code = readSourceLine(root, edge.file, edge.line);
        if (code) {
          evidence.push({
            kind: "cross-reference",
            source: `${edge.file}:${edge.line}`,
            quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
            note: `此处从 ${rule.upper} 直接依赖 ${rule.lower}`,
          });
        }
        out.push({
          category: "maintainability",
          severity: "high",
          confidence: 0.9,
          file: edge.file,
          range: { start: { line: edge.line, column: 0 }, end: { line: edge.line, column: 0 } },
          evidence,
          impact: `违反项目层次约定（${rule.source}）：${rule.upper} 直接依赖 ${rule.lower}，下层变更会直接冲击上层`,
          fixability: "review-required",
        });
      }
    }
    return out;
  },
};
