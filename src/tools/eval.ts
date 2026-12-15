#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { readReviewConfig } from "../config.js";
import { observe } from "../observer/observer.js";
import { RULES } from "../rules/index.js";
import { loadWeights } from "../evolution/weights.js";
import { compileAllPacks, pubkeyFromEnv } from "../rulepacks/loader.js";
import { runRules } from "../rules/engine.js";

/**
 * 离线评测：把扫描结果与人工标注的 ground truth 对比，产出 precision / recall。
 *
 * 同时执行「对照组检验」：与 ESLint 并行跑，统计本工具的发现中 ESLint 也能覆盖的比例。
 * 这是 ROADMAP 验收标准第 1、7 条的执行工具。
 */

export interface Label {
  ruleId: string;
  file: string;
  /** 1-based；匹配时允许 ±tolerance 行误差 */
  line: number;
  note?: string;
}

export interface LabelFile {
  /** 项目描述，仅用于报告 */
  project: string;
  /** 这些发现确实是问题（true positive 的判定标准） */
  confirmed: Label[];
  /** 这些位置看似问题但实际无害（标注为「不算误报」） */
  benign?: Label[];
}

export interface RuleScore {
  ruleId: string;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
}

export interface ControlGroupReport {
  /** 对照 linter 是否可用 */
  eslintAvailable: boolean;
  /** 用的是哪家 */
  linterName: string;
  /** 验收判据状态：linter 不可用时该判据未被评估，不能当作通过 */
  criterionStatus: "evaluated" | "not-evaluated";
  /** ESLint 报出的问题总数 */
  eslintProblems: number;
  /** 本工具的发现中，ESLint 同类规则也能覆盖的条数 */
  coveredByEslint: number;
  /** 本工具独有（ESLint 覆盖不到）的条数 */
  uniqueToUs: number;
  /** 覆盖比例，越低说明差异化越强 */
  overlapRatio: number;
  /** 我们的发现中人工确认的独有增量（需 labels 提供） */
  uniqueConfirmed: number;
}

export interface EvalReport {
  project: string;
  totalFindings: number;
  labeled: number;
  rules: RuleScore[];
  overall: { precision: number; recall: number };
  controlGroup: ControlGroupReport;
  /** 未被标注的发现 —— 需要人工补标才能算准 precision */
  unlabeled: Array<{ ruleId: string; file: string; line: number; impact: string }>;
}

/**
 * 各家 linter 规则 → 本工具规则的覆盖映射（对照组计算用）。
 * 只列「确定等价」的映射；拿不准的一律算 unmapped，绝不把不确定当差异。
 */
const LINTER_COVERAGE: Record<string, string> = {
  // 死代码 / 未使用
  "F401": "refactor/dead-export",
  "F841": "refactor/dead-export",
  "W0611": "refactor/dead-export",
  "W0612": "refactor/dead-export",
  "W0613": "refactor/dead-export",
  // 命名
  "C0103": "project/convention-violation",
  "N802": "project/convention-violation",
  "N803": "project/convention-violation",
  "N806": "project/convention-violation",
  // 复杂度 / 长函数
  "C901": "refactor/long-function",
  "R0912": "refactor/long-function",
  "R0915": "refactor/long-function",
  "PLR0912": "refactor/long-function",
  "PLR0915": "refactor/long-function",
  // 魔法数字
  "R2004": "refactor/magic-number",
  "PLR2004": "refactor/magic-number",
  // 重复代码
  "R0801": "refactor/duplicate-code",
  // 类型
  "ANN401": "type/any-abuse",
};
const ESLINT_COVERAGE: Record<string, string> = {
  "no-explicit-any": "type/any-abuse",
  "@typescript-eslint/no-explicit-any": "type/any-abuse",
  complexity: "refactor/long-function",
  "max-lines": "refactor/long-function",
  "max-lines-per-function": "refactor/long-function",
  "no-magic-numbers": "refactor/magic-number",
  "no-restricted-syntax": "project/convention-violation",
  "no-restricted-imports": "project/convention-violation",
  "import/no-restricted-paths": "project/convention-violation",
  "no-floating-promises": "correctness/missing-error-handling",
  "@typescript-eslint/no-floating-promises": "correctness/missing-error-handling",
};

export function matchLabels(
  findings: Array<{ ruleId: string; file: string; line: number; impact: string }>,
  labels: Label[],
  tolerance = 2,
): { matched: number; fp: Array<{ ruleId: string; file: string; line: number }>; fn: Label[] } {
  const used = new Set<number>();
  let matched = 0;
  for (const label of labels) {
    let hit = -1;
    for (let i = 0; i < findings.length; i++) {
      if (used.has(i)) continue;
      const f = findings[i]!;
      if (f.ruleId !== label.ruleId) continue;
      if (f.file !== label.file) continue;
      if (Math.abs(f.line - label.line) > tolerance) continue;
      hit = i;
      break;
    }
    if (hit >= 0) {
      used.add(hit);
      matched++;
    }
  }
  const fp = findings
    .filter((_, i) => !used.has(i))
    .map((f) => ({ ruleId: f.ruleId, file: f.file, line: f.line }));
  const fn = labels.filter((label) => {
    return !findings.some(
      (f) =>
        f.ruleId === label.ruleId &&
        f.file === label.file &&
        Math.abs(f.line - label.line) <= tolerance,
    );
  });
  return { matched, fp, fn };
}

function tryRun(root: string, cmdline: string): { ok: boolean; out: string } {
  try {
    const shell = process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "/bin/sh";
    const args = process.platform === "win32" ? ["/c", cmdline] : ["-c", cmdline];
    const out = execFileSync(shell, args, {
      cwd: root,
      encoding: "utf8",
      timeout: 5 * 60 * 1000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return { ok: true, out };
  } catch (err) {
    // linter 常以非零退出码表示「发现问题」，输出仍在 stdout
    const e = err as { stdout?: string };
    return { ok: typeof e.stdout === "string" && e.stdout.length > 0, out: e.stdout ?? "" };
  }
}

interface LinterHit {
  ruleId: string;
  /** 相对项目根的 posix 路径 */
  file: string;
  line: number;
}

interface LinterRun {
  available: boolean;
  problems: number;
  ruleIds: string[];
  hits: LinterHit[];
}

function toRel(root: string, file: string): string {
  const norm = file.replace(/\\/g, "/");
  const rootNorm = root.replace(/\\/g, "/").replace(/\/$/, "");
  return norm.startsWith(rootNorm) ? norm.slice(rootNorm.length + 1) : norm;
}

/** Python 侧对照组：ruff → flake8 → pylint，谁可用用谁。 */
function runPythonLinter(root: string): LinterRun {
  const ruff = tryRun(root, "python -m ruff check --output-format json .");
  if (ruff.ok && ruff.out.trim().startsWith("[")) {
    try {
      const items = JSON.parse(ruff.out) as Array<{
        code: string | null;
        filename: string;
        location?: { row?: number };
      }>;
      const hits: LinterHit[] = items.map((i) => ({
        ruleId: i.code ?? "",
        file: toRel(root, i.filename),
        line: i.location?.row ?? 0,
      }));
      return {
        available: true,
        problems: items.length,
        ruleIds: items.map((i) => i.code ?? "").filter(Boolean),
        hits,
      };
    } catch {
      /* 落到下一家 */
    }
  }
  const flake8 = tryRun(root, "python -m flake8 .");
  if (flake8.ok && /:\d+:\d+:/.test(flake8.out)) {
    const hits: LinterHit[] = [];
    for (const m of flake8.out.matchAll(/^(.+?):(\d+):\d+: ([A-Z][0-9]+)/gm)) {
      hits.push({ ruleId: m[3]!, file: toRel(root, m[1]!), line: Number(m[2]) });
    }
    return { available: true, problems: hits.length, ruleIds: hits.map((h) => h.ruleId), hits };
  }
  const pylint = tryRun(root, "python -m pylint --output-format text . 2>&1");
  if (pylint.ok && /:[0-9]+:[0-9]+: [A-Z][0-9]{4}:/.test(pylint.out)) {
    const hits: LinterHit[] = [];
    for (const m of pylint.out.matchAll(/^(.+?):(\d+):\d+: ([A-Z][0-9]{4}):/gm)) {
      hits.push({ ruleId: m[3]!, file: toRel(root, m[1]!), line: Number(m[2]) });
    }
    return { available: true, problems: hits.length, ruleIds: hits.map((h) => h.ruleId), hits };
  }
  return { available: false, problems: 0, ruleIds: [], hits: [] };
}

function runEslint(root: string): LinterRun {
  // ESLint 发现问题时退出码为 1 —— 必须走 tryRun 捕获 stdout，
  // 否则把「发现了问题」误判成「linter 不可用」（实测踩过）。
  const run = tryRun(root, "npx eslint . --format json --no-error-on-unmatched-pattern");
  if (!run.ok) return { available: false, problems: 0, ruleIds: [], hits: [] };
  try {
    const results = JSON.parse(run.out) as Array<{
      filePath: string;
      messages: Array<{ ruleId: string | null; line?: number }>;
    }>;
    const hits: LinterHit[] = [];
    for (const r of results) {
      for (const m of r.messages ?? []) {
        if (!m.ruleId) continue;
        hits.push({ ruleId: m.ruleId, file: toRel(root, r.filePath), line: m.line ?? 0 });
      }
    }
    return { available: true, problems: hits.length, ruleIds: hits.map((h) => h.ruleId), hits };
  } catch {
    return { available: false, problems: 0, ruleIds: [], hits: [] };
  }
}

/**
 * 覆盖判定按**代码事实**：linter 的实际命中位置，而不是「该规则类型在配置里开着」。
 * 同一文件同一行（±2）且映射到同一条本工具规则才算被覆盖。
 */
export function matchOverlap(
  findings: Array<{ ruleId: string; file: string; line: number }>,
  hits: LinterHit[],
): { covered: number; unique: number } {
  const mapped = (code: string): string | undefined => LINTER_COVERAGE[code] ?? ESLINT_COVERAGE[code];
  let covered = 0;
  for (const f of findings) {
    const hit = hits.some(
      (h) => mapped(h.ruleId) === f.ruleId && h.file === f.file && Math.abs(h.line - f.line) <= 2,
    );
    if (hit) covered++;
  }
  return { covered, unique: findings.length - covered };
}

export function evaluate(
  root: string,
  labels: LabelFile,
  forceRules: string[] = [],
): EvalReport {
  const config = readReviewConfig(root);
  for (const ruleId of forceRules) {
    config.ruleOverrides[ruleId] = true;
  }
  const facts = observe({ root, config });
  const weights = loadWeights(root);
  const packRules = compileAllPacks(root, pubkeyFromEnv()).rules;
  const result = runRules(
    [...RULES, ...packRules],
    { facts, root, config },
    { limit: 100000, weights: weights.weights },
  );
  const findings = result.findings.map((s) => ({
    ruleId: s.finding.ruleId,
    file: s.finding.file,
    line: s.finding.range.start.line,
    impact: s.finding.impact,
  }));

  // 被标注为 benign 的位置不算误报
  const benign = labels.benign ?? [];
  const isBenign = (f: { ruleId: string; file: string; line: number }): boolean =>
    benign.some(
      (b) => b.ruleId === f.ruleId && b.file === f.file && Math.abs(b.line - f.line) <= 2,
    );

  const byRule = new Map<string, RuleScore>();
  for (const rule of RULES) {
    const ruleFindings = findings.filter((f) => f.ruleId === rule.meta.id);
    const ruleLabels = labels.confirmed.filter((l) => l.ruleId === rule.meta.id);
    const m = matchLabels(ruleFindings, ruleLabels);
    const fpCount = m.fp.filter((f) => !isBenign(f)).length;
    byRule.set(rule.meta.id, {
      ruleId: rule.meta.id,
      truePositives: m.matched,
      falsePositives: fpCount,
      falseNegatives: m.fn.length,
      precision:
        m.matched + fpCount === 0 ? 1 : m.matched / (m.matched + fpCount),
      recall: m.matched + m.fn.length === 0 ? 1 : m.matched / (m.matched + m.fn.length),
    });
  }

  const totalTp = [...byRule.values()].reduce((s, r) => s + r.truePositives, 0);
  const totalFp = [...byRule.values()].reduce((s, r) => s + r.falsePositives, 0);
  const totalFn = [...byRule.values()].reduce((s, r) => s + r.falseNegatives, 0);

  // 对照组：ESLint（TS/JS）或 Python linter（ruff/flake8/pylint）
  // 覆盖判定按 linter 的**实际命中位置**（matchOverlap），不按配置写法 ——
  // 否则把 "error" 改成 "warn" 就能把 FAIL 变 PASS。
  const eslint = runEslint(root);
  const pyLinter = runPythonLinter(root);
  const linter = eslint.available ? eslint : pyLinter;
  const linterName = eslint.available ? "eslint" : pyLinter.available ? "python-linter" : "none";
  const overlap = matchOverlap(
    findings.map((f) => ({ ruleId: f.ruleId, file: f.file, line: f.line })),
    linter.hits,
  );
  const coveredByEslint = overlap.covered;
  const uniqueToUs = overlap.unique;
  // 独有增量 = 被人工确认、且 linter 实际命中位置覆盖不到的发现
  const uniqueConfirmed = findings.filter(
    (f) =>
      matchOverlap([{ ruleId: f.ruleId, file: f.file, line: f.line }], linter.hits).covered === 0 &&
      labels.confirmed.some(
        (l) => l.ruleId === f.ruleId && l.file === f.file && Math.abs(l.line - f.line) <= 2,
      ),
  ).length;

  return {
    project: labels.project,
    totalFindings: findings.length,
    labeled: labels.confirmed.length,
    rules: [...byRule.values()],
    overall: {
      precision: totalTp + totalFp === 0 ? 1 : totalTp / (totalTp + totalFp),
      recall: totalTp + totalFn === 0 ? 1 : totalTp / (totalTp + totalFn),
    },
    controlGroup: {
      eslintAvailable: linter.available,
      linterName,
      criterionStatus: linter.available ? ("evaluated" as const) : ("not-evaluated" as const),
      eslintProblems: linter.problems,
      coveredByEslint,
      uniqueToUs,
      overlapRatio: findings.length === 0 ? 0 : coveredByEslint / findings.length,
      uniqueConfirmed,
    },
    unlabeled: findings.filter((f) => !isBenign(f))
      .filter((f) =>
        !labels.confirmed.some(
          (l) => l.ruleId === f.ruleId && l.file === f.file && Math.abs(l.line - f.line) <= 2,
        ),
      )
      .map((f) => ({ ...f })),
  };
}

export function renderEvalMarkdown(report: EvalReport): string {
  const lines: string[] = [];
  lines.push(`# 评测报告：${report.project}`);
  lines.push("");
  lines.push(`- 发现总数：${report.totalFindings}，标注数：${report.labeled}`);
  lines.push(`- 整体 precision：${report.overall.precision.toFixed(3)}，recall：${report.overall.recall.toFixed(3)}`);
  lines.push("");
  lines.push("## 分规则");
  lines.push("");
  lines.push("| 规则 | TP | FP | FN | precision | recall |");
  lines.push("|---|---|---|---|---|---|");
  for (const r of report.rules) {
    lines.push(
      `| \`${r.ruleId}\` | ${r.truePositives} | ${r.falsePositives} | ${r.falseNegatives} | ${r.precision.toFixed(3)} | ${r.recall.toFixed(3)} |`,
    );
  }
  lines.push("");
  lines.push("## 对照组（ESLint）");
  lines.push("");
  const cg = report.controlGroup;
  if (!cg.eslintAvailable) {
    lines.push("对照 linter 不可用（ESLint / ruff / flake8 / pylint 均未配置或未安装），本次未执行对照组检验 —— 对照组判据**未被评估**，不能当作通过。");
  } else {
    lines.push(`- ESLint 问题数：${cg.eslintProblems}`);
    lines.push(`- 本工具发现中 ESLint 也能覆盖：${cg.coveredByEslint}（${(cg.overlapRatio * 100).toFixed(1)}%）`);
    lines.push(`- 本工具独有：${cg.uniqueToUs}，其中人工确认的独有增量：${cg.uniqueConfirmed}`);
    lines.push("  - 验收标准：覆盖比例 < 20%，且独有增量 > 0");
  }
  lines.push("");
  if (report.unlabeled.length > 0) {
    lines.push(`## 待人工标注（${report.unlabeled.length} 条）`);
    lines.push("");
    lines.push("这些发现尚未被标注，precision 的真实值取决于它们的判定结果。");
    lines.push("");
    for (const f of report.unlabeled.slice(0, 50)) {
      lines.push(`- ${f.ruleId} \`${f.file}:${f.line}\` ${f.impact.slice(0, 60)}`);
    }
  }
  return lines.join("\n");
}
