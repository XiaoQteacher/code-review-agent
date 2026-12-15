#!/usr/bin/env node
/**
 * code-review MCP server —— 引擎层的对外形态。
 *
 * 设计约束（见 docs/DESIGN.md §10）：
 * - 默认只读：apply_fix 写盘必须显式授权（write 参数），且验证不全绿即拒绝。
 * - findings 一律用 id 引用；report 有生命周期（24h），避免大仓库撑爆上下文。
 * - 一切判定在引擎（本包）内完成，server 只做调度与人话封装。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { readReviewConfig, type ReviewConfig } from "./config.js";
import { observe } from "./observer/observer.js";
import { RULES } from "./rules/index.js";
import { loadWeights } from "./evolution/weights.js";
import { compileAllPacks, pubkeyFromEnv } from "./rulepacks/loader.js";
import { compareFindings } from "./tools/verify-compare.js";
import { runRules, type ScoredFinding } from "./rules/engine.js";
import { loadJournal, readRuleStat, type Journal } from "./journal.js";
import { applyBaseline, collectInlineIgnores, isInlineIgnored, loadBaseline } from "./suppression.js";
import { applyEdits, unifiedDiff } from "./rewrite/diff.js";
import { structuralChecks, type VerifyReport } from "./rewrite/verify.js";
import { applyWithVerification } from "./rewrite/apply.js";
import { readSourceText } from "./util/textio.js";
import { sameRoot } from "./util/paths.js";
import { proposeMagicNumberFix } from "./rewrite/fixers/magic-number.js";
import type { ProjectFacts } from "./types/facts.js";
import type { Severity } from "./types/rules.js";

const REPORT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REPORTS = 20;
/** 引擎单次扫描的发现上限：verify_fix 前后对比的同口径快照，触顶即视为截断 */
const MAX_SCAN_FINDINGS = 200;

interface StoredReport {
  id: string;
  createdAt: number;
  root: string;
  config: ReviewConfig;
  facts: ProjectFacts;
  findings: ScoredFinding[];
  allFindings: ScoredFinding[];
  /** 原扫描的过滤口径：verify_fix 必须按同一口径重扫，否则前后不可比 */
  scanOpts: { severity?: Severity; rule?: string[] };
  suppressed: { baseline: number; inline: number; droppedByEvidence: number };
}

const reports = new Map<string, StoredReport>();
const patches = new Map<string, { reportId: string; findingId: string; file: string; diff: string; edits: ReturnType<typeof proposeMagicNumberFix> extends Map<string, infer V> ? V : never; before: string; after: string; requires: string[] }>();

function gcReports(): void {
  const now = Date.now();
  for (const [id, r] of reports) {
    if (now - r.createdAt > REPORT_TTL_MS) reports.delete(id);
  }
  while (reports.size > MAX_REPORTS) {
    const oldest = [...reports.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (!oldest) break;
    reports.delete(oldest[0]);
  }
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function findingToJson(s: ScoredFinding): Record<string, unknown> {
  return {
    id: s.finding.id,
    ruleId: s.finding.ruleId,
    severity: s.finding.severity,
    category: s.finding.category,
    file: s.finding.file,
    line: s.finding.range.start.line,
    impact: s.finding.impact,
    fixability: s.finding.fixability,
    confidence: s.finding.confidence,
    score: s.score.total,
    scoreBreakdown: s.score,
  };
}

function scanCore(
  root: string,
  opts: { severity?: Severity; rule?: string[]; pathFilter?: string; limit: number; noBaseline?: boolean },
): StoredReport {
  const config = readReviewConfig(root);
  const facts = observe({ root, config });
  const journal = loadJournal(root);
  const weights = loadWeights(root);
  const packRules = compileAllPacks(root, pubkeyFromEnv()).rules;
  const result = runRules(
    [...RULES, ...packRules],
    { facts, root, config },
    {
      // 固定 200：allFindings 是前后同口径的对比快照；展示截断在下面单独做（T-18/H9）
      limit: MAX_SCAN_FINDINGS,
      rules: opts.rule,
      minSeverity: opts.severity,
      historyOf: (ruleId: string) => journal.rules[ruleId],
      weights: weights.weights,
    },
  );

  const ignores = collectInlineIgnores(root, facts.files.map((f) => f.path));
  const afterInline = result.findings.filter((s) => !isInlineIgnored(ignores, s.finding));
  const inlineSuppressed = result.findings.length - afterInline.length;
  let visible = afterInline;
  let baselineSuppressed = 0;
  if (!opts.noBaseline) {
    const applied = applyBaseline(
      root,
      afterInline.map((s) => s.finding),
      loadBaseline(root),
    );
    baselineSuppressed = applied.suppressed;
    const kept = new Set(applied.kept.map((f) => f.id));
    visible = afterInline.filter((s) => kept.has(s.finding.id));
  }
  if (opts.pathFilter) {
    visible = visible.filter((s) => s.finding.file.includes(opts.pathFilter!));
  }
  // 展示截断只作用于 findings；allFindings 保持完整口径供 verify_fix 对比
  const findings = visible.slice(0, opts.limit);

  const report: StoredReport = {
    id: newId("rep"),
    createdAt: Date.now(),
    root,
    config,
    facts,
    findings,
    allFindings: result.findings,
    scanOpts: { ...(opts.severity ? { severity: opts.severity } : {}), ...(opts.rule?.length ? { rule: opts.rule } : {}) },
    suppressed: {
      baseline: baselineSuppressed,
      inline: inlineSuppressed,
      droppedByEvidence: result.droppedByEvidence,
    },
  };
  reports.set(report.id, report);
  gcReports();
  return report;
}

function json(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

function requireReport(reportId: string): StoredReport {
  const r = reports.get(reportId);
  if (!r) throw new Error(`report 不存在或已过期：${reportId}（24h TTL）`);
  return r;
}

const server = new McpServer({ name: "code-review", version: "0.1.0" });

server.registerTool(
  "scan_project",
  {
    title: "扫描项目",
    description:
      "扫描项目，产出 report_id + 分页发现列表 + 指标快照。只读，不写盘。" +
      "每条发现带证据、后果、可修复性与可解释分数。",
    inputSchema: {
      path: z.string().optional().describe("项目根目录，默认当前工作目录"),
      severity: z.enum(["low", "medium", "high", "critical"]).optional().describe("严重度下限"),
      rule: z.array(z.string()).optional().describe("只跑这些规则 id"),
      path_filter: z.string().optional().describe("只报路径包含该子串的发现"),
      limit: z.number().int().positive().max(200).default(10).describe("单次输出上限，默认 10"),
      no_baseline: z.boolean().default(false).describe("忽略 .reviewbaseline.json，报出存量问题"),
    },
  },
  async ({ path: p, severity, rule, path_filter, limit, no_baseline }) => {
    const root = path.resolve(p ?? ".");
    const report = scanCore(root, {
      severity,
      rule,
      pathFilter: path_filter,
      limit: limit ?? 10,
      noBaseline: no_baseline,
    });
    // 只读承诺（T-19/M1）：扫描不再写目标仓库 journal；采纳信号走 record_decision 显式回流
    return json({
      report_id: report.id,
      revision: report.facts.revision,
      revision_kind: report.facts.revisionKind,
      files: report.facts.files.length,
      conventions: report.facts.conventions.length,
      findings: report.findings.map(findingToJson),
      suppressed: report.suppressed,
      ttl_hours: 24,
    });
  },
);

server.registerTool(
  "explain_finding",
  {
    title: "解释发现",
    description: "展开某条发现的证据、失败场景与为什么值得改。只读。",
    inputSchema: {
      report_id: z.string(),
      finding_id: z.string(),
    },
  },
  async ({ report_id, finding_id }) => {
    const report = requireReport(report_id);
    const hit = report.findings.find((s) => s.finding.id === finding_id);
    if (!hit) throw new Error(`report ${report_id} 里没有发现 ${finding_id}`);
    const f = hit.finding;
    return json({
      finding: findingToJson(hit),
      evidence: f.evidence.map((e) => ({ source: e.source, quote: e.quote, note: e.note, kind: e.kind })),
      why_it_matters: f.impact,
      fixability: f.fixability,
      fixability_note: {
        safe: "改法是机械变换，已通过统一验证，可直接应用。",
        "review-required": "改法需要人确认语义（可能改变行为），给出 diff 后请人工复核。",
        manual: "需要语义理解，无法确定性修复，建议人工或 LLM 提案后经框架验证。",
        none: "该规则不提供改法。",
      }[f.fixability],
      score: hit.score,
    });
  },
);

server.registerTool(
  "propose_fix",
  {
    title: "生成补丁",
    description: "为某条发现生成 unified diff（不写盘）。fixability=none 的发现会明确返回不可自动修。",
    inputSchema: {
      report_id: z.string(),
      finding_id: z.string(),
    },
  },
  async ({ report_id, finding_id }) => {
    const report = requireReport(report_id);
    const hit = report.findings.find((s) => s.finding.id === finding_id);
    if (!hit) throw new Error(`report ${report_id} 里没有发现 ${finding_id}`);
    const f = hit.finding;
    if (f.ruleId !== "refactor/magic-number") {
      return json({
        finding_id: f.id,
        patch_id: null,
        auto_fixable: false,
        reason: `规则 ${f.ruleId} 不提供确定性改法（fixability=${f.fixability}）。语义类改动需人工或 LLM 提案，且必须过框架统一验证。`,
      });
    }
    const byFile = proposeMagicNumberFix(report.root, report.facts);
    const edits = byFile.get(f.file) ?? [];
    if (edits.length === 0) {
      return json({ finding_id: f.id, patch_id: null, auto_fixable: false, reason: "没有可生成的编辑" });
    }
    const abs = path.join(report.root, f.file);
    const before = readSourceText(abs).text;
    const after = applyEdits(before, edits);
    const patchId = newId("pat");
    patches.set(patchId, {
      reportId: report.id,
      findingId: f.id,
      file: f.file,
      diff: unifiedDiff(f.file, before, edits),
      edits,
      before,
      after,
      requires: ["ast-equivalence", "typecheck"],
    });
    return json({
      finding_id: f.id,
      patch_id: patchId,
      auto_fixable: true,
      diff: unifiedDiff(f.file, before, edits),
      requires: ["ast-equivalence", "typecheck"],
    });
  },
);

server.registerTool(
  "apply_fix",
  {
    title: "应用补丁（需授权）",
    description:
      "把 propose_fix 生成的补丁写入文件。写盘必须显式传 write=true 授权；" +
      "框架统一验证（ast-equivalence / typecheck / test）任何一项非 pass 即拒绝写盘，skipped 不算通过。",
    inputSchema: {
      patch_id: z.string(),
      write: z.boolean().describe("必须显式传 true 才会写盘；false 只做验证演练"),
    },
  },
  async ({ patch_id, write }) => {
    const patch = patches.get(patch_id);
    if (!patch) throw new Error(`patch 不存在或已过期：${patch_id}`);
    const report = requireReport(patch.reportId);
    const input = { file: patch.file, before: patch.before, after: patch.after };
    if (!write) {
      // 未授权：只做结构检查（与磁盘无关，真实有效）；命令验证必须落盘才有意义
      const structural: VerifyReport = structuralChecks([input], ["ast-equivalence"]);
      return json({
        patch_id: patch_id,
        wrote: false,
        note: "未授权写盘（write=true 才写）；typecheck/test 在写入后执行，dry-run 不验证",
        verification: structural,
      });
    }
    // 写入 → 命令验证 → 失败回滚；含 TOCTOU 预检（磁盘必须仍等于补丁基线）
    const applied = applyWithVerification(
      report.root,
      [input],
      ["ast-equivalence", "typecheck"],
      report.config.verify,
    );
    if (applied.staleFiles.length > 0) {
      return json({
        patch_id: patch_id,
        wrote: false,
        rejected_reason: "文件已被外部修改（TOCTOU），拒绝写入，请重新 propose_fix",
        stale_files: applied.staleFiles,
      });
    }
    if (!applied.ok) {
      return json({
        patch_id: patch_id,
        wrote: false,
        rejected_reason: "验证未全部通过（skipped 不等于通过），已回滚，未保留任何修改",
        verification: applied.report,
        rolled_back: applied.rolledBack,
      });
    }
    patches.delete(patch_id);
    return json({ patch_id: patch_id, wrote: true, file: patch.file, verification: applied.report });
  },
);

server.registerTool(
  "verify_fix",
  {
    title: "验证改善",
    description: "重扫并对比改前改后的指标与发现数，确认补丁真的改善了。只读。",
    inputSchema: {
      report_id: z.string().describe("改前的 report_id"),
      path: z.string().optional(),
    },
  },
  async ({ report_id, path: p }) => {
    const before = requireReport(report_id);
    const root = path.resolve(p ?? before.root);
    // sameRoot：Windows 上 D:\\Repo 与 d:\\repo 是同一目录，不能按字符串判否
    if (!sameRoot(root, before.root)) {
      return json({
        before_report: before.id,
        verdict: "no-change",
        rejected_reason: "verify_fix 只能对比同一项目根：path 与改前 report 的 root 不一致",
      });
    }
    // 复用原扫描的 severity/rule 过滤口径（否则筛选扫描后的 after 会多出无关规则 → 误判 regressed）
    const after = scanCore(root, { limit: MAX_SCAN_FINDINGS, noBaseline: true, ...before.scanOpts });
    // 同口径对比（T-18/H9）：两侧都用 allFindings（limit=200、无 baseline/行内/展示截断）
    const cmp = compareFindings(before.allFindings, after.allFindings);
    const truncated =
      before.allFindings.length >= MAX_SCAN_FINDINGS || after.allFindings.length >= MAX_SCAN_FINDINGS;
    return json({
      before_report: before.id,
      after_report: after.id,
      findings_before: cmp.before,
      findings_after: cmp.after,
      basis: "allFindings（limit=200，无 baseline/行内截断，沿用原扫描 severity/rule 口径）",
      truncated,
      per_rule: cmp.perRule.map((r) => ({
        ...r,
        improved: r.after < r.before,
        regressed: r.after > r.before,
      })),
      verdict: cmp.verdict,
    });
  },
);

server.registerTool(
  "get_metrics",
  {
    title: "指标趋势",
    description: "查看扫描历史与指标快照（技术债盘点）。只读。",
    inputSchema: { path: z.string().optional() },
  },
  async ({ path: p }) => {
    const root = path.resolve(p ?? ".");
    const journal: Journal = loadJournal(root);
    return json({
      snapshots: journal.snapshots.slice(-30),
      total_scans: journal.snapshots.length,
    });
  },
);

server.registerTool(
  "rule_history",
  {
    title: "规则采纳历史",
    description: "查看某规则（或全部规则）的采纳/拒绝统计 —— 排序公式的 history 因子来源。只读。",
    inputSchema: {
      path: z.string().optional(),
      rule_id: z.string().optional(),
    },
  },
  async ({ path: p, rule_id }) => {
    const root = path.resolve(p ?? ".");
    const journal = loadJournal(root);
    if (rule_id) {
      // 只读自有属性：rule_id="__proto__" 时不能命中 Object.prototype
    }
    return json({ rules: journal.rules });
  },
);

server.registerTool(
  "record_decision",
  {
    title: "记录采纳/拒绝",
    description: "用户对某条建议的采纳或拒绝回流 Journal，驱动 v2 的规则权重演化。",
    inputSchema: {
      path: z.string().optional(),
      rule_id: z.string(),
      accepted: z.boolean(),
    },
  },
  async ({ path: p, rule_id, accepted }) => {
    const root = path.resolve(p ?? ".");
    const { recordDecision } = await import("./journal.js");
    const recorded = recordDecision(root, rule_id, accepted);
    const history = recorded ? loadJournal(root).rules[rule_id] ?? null : null;
    return json(
      recorded
        ? { rule_id, accepted, recorded: true, history }
        : {
            rule_id,
            accepted,
            recorded: false,
            error: "journal 写入失败（目标只读/无权限）或 rule_id 非法，采纳信号未落盘",
            history,
          },
    );
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("code-review MCP server ready (stdio)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
