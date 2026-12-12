import type { ProjectFacts } from "../types/facts.js";
import type { ScoredFinding } from "../rules/engine.js";

export interface ReportMeta {
  root: string;
  generatedAt: string;
  baselineSuppressed: number;
  inlineSuppressed: number;
  droppedByEvidence: number;
  totalCandidates: number;
}

function fmtSource(f: { file: string; range: { start: { line: number } } }): string {
  return `${f.file}:${f.range.start.line}`;
}

export function renderMarkdown(
  findings: ScoredFinding[],
  facts: ProjectFacts,
  meta: ReportMeta,
): string {
  const out: string[] = [];
  out.push("# 代码审查报告");
  out.push("");
  out.push(`- 基准：\`${facts.revision}\`（${facts.revisionKind}）`);
  out.push(`- 扫描文件：${facts.files.length}，提取到约定：${facts.conventions.length} 条`);
  out.push(`- 候选发现：${meta.totalCandidates}，因证据不足丢弃：${meta.droppedByEvidence}`);
  out.push(`- 基线抑制：${meta.baselineSuppressed}，行内抑制：${meta.inlineSuppressed}`);
  out.push("");
  if (findings.length === 0) {
    out.push("本次扫描没有达到证据门槛的发现。");
    out.push("");
    return out.join("\n");
  }
  out.push(`## 发现（${findings.length} 条，按影响排序）`);
  out.push("");
  const byRule = new Map<string, number>();
  for (const s of findings) {
    byRule.set(s.finding.ruleId, (byRule.get(s.finding.ruleId) ?? 0) + 1);
  }
  out.push(
    `- 规则分布：${[...byRule.entries()]
      .map(([id, n]) => `\`${id}\` × ${n}`)
      .join("、")}`,
  );
  out.push("");
  findings.forEach((s, i) => {
    const f = s.finding;
    out.push(`### ${i + 1}. [${f.severity}] ${f.impact.split("（")[0]!.trim()}`);
    out.push("");
    out.push(`- 位置：\`${fmtSource(f)}\``);
    out.push(`- 规则：\`${f.ruleId}\` v${f.ruleVersion}`);
    out.push(`- 类别：${f.category}｜置信度：${f.confidence}`);
    out.push(`- 后果：${f.impact}`);
    out.push(`- 可修复性：${f.fixability}`);
    out.push(`- 分数：${s.score.total}（严重度 ${s.score.severityWeight} × 证据 ${s.score.evidenceStrength} × 可修复 ${s.score.fixabilityFactor} × 历史 ${s.score.historyFactor}）`);
    out.push("- 证据：");
    for (const e of f.evidence) {
      out.push(`  - \`${e.source}\` — ${e.note}`);
      out.push(`    > ${e.quote}`);
    }
    out.push("");
  });
  return out.join("\n");
}

export function renderJson(
  findings: ScoredFinding[],
  facts: ProjectFacts,
  meta: ReportMeta,
): string {
  return JSON.stringify(
    {
      meta: { ...meta, revision: facts.revision, revisionKind: facts.revisionKind },
      stats: {
        files: facts.files.length,
        conventions: facts.conventions.length,
        symbols: facts.symbols.length,
        moduleEdges: facts.modules.length,
      },
      findings: findings.map((s) => ({
        ...s.finding,
        score: s.score,
      })),
    },
    null,
    2,
  );
}
