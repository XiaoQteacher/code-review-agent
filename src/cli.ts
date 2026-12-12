#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

import { readReviewConfig } from "./config.js";
import { observe } from "./observer/observer.js";
import { RULES } from "./rules/index.js";
import { runRules } from "./rules/engine.js";
import {
  applyBaseline,
  baselineFromFindings,
  collectInlineIgnores,
  isInlineIgnored,
  loadBaseline,
  saveBaseline,
} from "./suppression.js";
import { loadJournal, recordScan, recordWeightChange } from "./journal.js";
import { compileAllPacks } from "./rulepacks/loader.js";
import {
  applyWeightChanges,
  loadWeights,
  proposeWeightChanges,
  rollbackWeights,
} from "./evolution/weights.js";
import { renderJson, renderMarkdown } from "./report/report.js";
import { proposeMagicNumberFix } from "./rewrite/fixers/magic-number.js";
import { applyEdits, unifiedDiff, unifiedDiffBetween } from "./rewrite/diff.js";
import { applyWithVerification } from "./rewrite/apply.js";
import { structuralChecks } from "./rewrite/verify.js";
import { readSourceText, writeSourceText } from "./util/textio.js";
import { readSourceLines } from "./util/source.js";
import { resolveProvider } from "./llm/provider.js";
import { proposeLlmFix, LLM_VERIFY } from "./llm/proposer.js";
import type { Severity } from "./types/rules.js";
import type { LabelFile } from "./tools/eval.js";

interface Args {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let cmd = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (!cmd) {
      cmd = a;
    } else {
      positional.push(a);
    }
  }
  return { cmd, positional, flags };
}

function num(flags: Args["flags"], key: string, fallback: number): number {
  const v = flags[key];
  if (typeof v !== "string") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function list(flags: Args["flags"], key: string): string[] {
  const v = flags[key];
  if (typeof v !== "string") return [];
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

function cmdScan(args: Args): number {
  const root = path.resolve(args.positional[0] ?? ".");
  const config = readReviewConfig(root);
  const facts = observe({ root, config });

  const limit = num(args.flags, "limit", config.maxFindings);
  const rules = list(args.flags, "rule");
  const minSeverity = (typeof args.flags["severity"] === "string"
    ? args.flags["severity"]
    : undefined) as Severity | undefined;

  // 历史采纳率在打分阶段就生效（排序与截断都会反映它）
  const journal = loadJournal(root);
  const weights = loadWeights(root);
  const packRules = compileAllPacks(root).rules;
  const result = runRules(
    [...RULES, ...packRules],
    { facts, root, config },
    {
      limit,
      rules,
      minSeverity,
      historyOf: (ruleId) => journal.rules[ruleId],
      weights: weights.weights,
    },
  );

  // 行内抑制
  const ignores = collectInlineIgnores(root, facts.files.map((f) => f.path));
  const afterInline = result.findings.filter((s) => !isInlineIgnored(ignores, s.finding));
  const inlineSuppressed = result.findings.length - afterInline.length;

  // 基线抑制
  const baseline = loadBaseline(root);
  const useBaseline = args.flags["no-baseline"] !== true;
  let kept = afterInline.map((s) => s.finding);
  let baselineSuppressed = 0;
  if (useBaseline) {
    const applied = applyBaseline(root, kept, baseline);
    kept = applied.kept;
    baselineSuppressed = applied.suppressed;
  }
  const keptIds = new Set(kept.map((f) => f.id));
  const finalFindings = afterInline.filter((s) => keptIds.has(s.finding.id));

  const meta = {
    root,
    generatedAt: new Date().toISOString(),
    baselineSuppressed,
    inlineSuppressed,
    droppedByEvidence: result.droppedByEvidence,
    totalCandidates: result.totalCandidates,
  };

  if (args.flags["update-baseline"]) {
    const all = afterInline.map((s) => s.finding);
    saveBaseline(root, baselineFromFindings(root, all));
    process.stderr.write(`已更新基线：${all.length} 条存量发现\n`);
  }

  recordScan(root, {
    at: meta.generatedAt,
    revision: facts.revision,
    revisionKind: facts.revisionKind,
    files: facts.files.length,
    findings: finalFindings.length,
    byRule: finalFindings.reduce<Record<string, number>>((acc, s) => {
      acc[s.finding.ruleId] = (acc[s.finding.ruleId] ?? 0) + 1;
      return acc;
    }, {}),
  });

  const format = typeof args.flags["format"] === "string" ? args.flags["format"] : "md";
  process.stdout.write(
    format === "json"
      ? renderJson(finalFindings, facts, meta) + "\n"
      : renderMarkdown(finalFindings, facts, meta),
  );
  // CI advisory（v1）：达到阈值以退出码 1 通知 CI，是否阻塞由 CI 配置决定
  const failOn = typeof args.flags["fail-on"] === "string" ? (args.flags["fail-on"] as Severity) : undefined;
  if (failOn) {
    const rank: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };
    const hit = finalFindings.some((s) => rank[s.finding.severity] >= rank[failOn]);
    return hit ? 1 : 0;
  }
  return 0;
}

function cmdConventions(args: Args): number {
  const root = path.resolve(args.positional[0] ?? ".");
  const config = readReviewConfig(root);
  const facts = observe({ root, config });
  if (facts.conventions.length === 0) {
    process.stdout.write("未提取到任何项目约定。\n");
    return 0;
  }
  process.stdout.write(`提取到 ${facts.conventions.length} 条项目约定：\n\n`);
  for (const c of facts.conventions) {
    const src = c.line > 0 ? `${c.source}:${c.line}` : c.source;
    process.stdout.write(`- [${c.kind}] ${src}\n  ${c.quote}\n  → ${JSON.stringify(c.clause)}\n`);
  }
  return 0;
}

function cmdFix(args: Args): number {
  const root = path.resolve(args.positional[0] ?? ".");
  const config = readReviewConfig(root);
  const facts = observe({ root, config });
  const ruleId = typeof args.flags["rule"] === "string" ? args.flags["rule"] : "refactor/magic-number";

  if (ruleId !== "refactor/magic-number") {
    process.stderr.write(`规则 ${ruleId} 暂不支持自动修复（当前只有 refactor/magic-number 有确定性改法）。\n`);
    return 2;
  }

  const byFile = proposeMagicNumberFix(root, facts);
  if (byFile.size === 0) {
    process.stdout.write("没有可自动修复的发现。\n");
    return 0;
  }

  const inputs: Array<{ file: string; before: string; after: string }> = [];
  const diffs: string[] = [];
  for (const [file, edits] of byFile) {
    const abs = path.join(root, file);
    const before = readSourceText(abs).text;
    const after = applyEdits(before, edits);
    inputs.push({ file, before, after });
    diffs.push(unifiedDiff(file, before, edits));
  }

  const rule = RULES.find((r) => r.meta.id === ruleId);
  const requires = rule?.meta.requires ?? ["ast-equivalence"];

  process.stdout.write(diffs.join(""));

  if (args.flags["write"] !== true) {
    // dry-run：只做结构检查。typecheck/test 必须在补丁落盘后才有意义，
    // dry-run 不落盘，这两项如实标注「未验证」，不假装通过。
    const structural = structuralChecks(inputs, requires);
    process.stdout.write("\n--- 验证结果（dry-run） ---\n");
    for (const r of structural.results) {
      process.stdout.write(`- [${r.status}] ${r.kind}：${r.detail}\n`);
    }
    process.stdout.write("- [skipped] typecheck/test：dry-run 不落盘，命令验证在 --write 时执行\n");
    process.stdout.write("\n（dry-run：加 --write 才会落盘并执行命令验证）\n");
    return 0;
  }

  // 写入 → 命令验证 → 失败回滚（ADR-023）
  const applied = applyWithVerification(root, inputs, requires, config.verify);
  process.stdout.write("\n--- 验证结果 ---\n");
  for (const r of applied.report.results) {
    process.stdout.write(`- [${r.status}] ${r.kind}：${r.detail}\n`);
  }
  if (applied.staleFiles.length > 0) {
    process.stderr.write(`文件已被外部修改，拒绝写入：${applied.staleFiles.join("，")}\n`);
    return 1;
  }
  if (!applied.ok) {
    process.stderr.write(
      `验证未全部通过，已回滚，未保留任何修改${
        applied.rolledBack.length > 0 ? `（回滚：${applied.rolledBack.join("，")}）` : ""
      }。\n`,
    );
    return 1;
  }
  process.stdout.write(`已写入 ${applied.written.length} 个文件。\n`);
  return 0;
}

async function cmdEval(args: Args): Promise<number> {
  const root = path.resolve(args.positional[0] ?? ".");
  const labelsPath = typeof args.flags["labels"] === "string"
    ? args.flags["labels"]
    : path.join(root, "expected.json");
  let labels: LabelFile;
  try {
    labels = JSON.parse(fs.readFileSync(labelsPath, "utf8")) as LabelFile;
  } catch {
    process.stderr.write(`读不到标注文件：${labelsPath}\n`);
    return 2;
  }
  const forceRules = list(args.flags, "force-rule");
  const { evaluate, renderEvalMarkdown } = await import("./tools/eval.js");
  const report = evaluate(root, labels, forceRules);
  const format = typeof args.flags["format"] === "string" ? args.flags["format"] : "md";
  process.stdout.write(
    format === "json" ? JSON.stringify(report, null, 2) + "\n" : renderEvalMarkdown(report),
  );
  return 0;
}

async function cmdProposeLlm(args: Args): Promise<number> {
  const root = path.resolve(args.positional[0] ?? ".");
  const config = readReviewConfig(root);
  const provider = resolveProvider(config.llm);
  if (!provider) {
    process.stderr.write(
      "LLM 提案未启用：需要 .reviewrc 里 llm.allowRemote=true，且提供 endpoint/model/envKey；" +
        "key 从环境变量读取，配置里只存变量名（ADR-011）。\n",
    );
    return 2;
  }
  const findingId = typeof args.flags["finding"] === "string" ? args.flags["finding"] : "";
  if (!findingId) {
    process.stderr.write("缺少 --finding <finding-id>（可用 scan 的 JSON 输出拿到 id）。\n");
    return 2;
  }
  const facts = observe({ root, config });
  const result = runRules(RULES, { facts, root, config }, { limit: 500 });
  const hit = result.findings.find((s) => s.finding.id === findingId);
  if (!hit) {
    process.stderr.write(`没找到发现：${findingId}\n`);
    return 2;
  }
  const sourceLines = readSourceLines(root, hit.finding.file);
  const before = readSourceText(path.join(root, hit.finding.file)).text;
  const language = hit.finding.file.endsWith(".py") ? "python" : "typescript";
  const proposal = await proposeLlmFix(provider, hit.finding, facts, sourceLines, language);
  if (!proposal.after) {
    process.stderr.write("LLM 返回内容里没有 ```begin-file … ```end-file 完整文件，放弃提案。\n");
    process.stdout.write(proposal.raw.slice(0, 2000) + "\n");
    return 1;
  }
  process.stdout.write(unifiedDiffBetween(hit.finding.file, before, proposal.after));
  // LLM 提案是语义改动：不用 ast-equivalence（结构等价会把合法改动判死），
  // 安全网是 api-diff + typecheck + test（见 llm/proposer.ts）。
  const input = { file: hit.finding.file, before, after: proposal.after };
  if (args.flags["write"] !== true) {
    const structural = structuralChecks([input], LLM_VERIFY);
    process.stdout.write("\n--- 验证结果（dry-run） ---\n");
    for (const r of structural.results) {
      process.stdout.write(`- [${r.status}] ${r.kind}：${r.detail}\n`);
    }
    process.stdout.write("- [skipped] typecheck/test：dry-run 不落盘，命令验证在 --write 时执行\n");
    process.stdout.write("\n（dry-run：加 --write 才落盘并执行命令验证）\n");
    return 0;
  }
  const applied = applyWithVerification(root, [input], LLM_VERIFY, config.verify);
  process.stdout.write("\n--- 验证结果 ---\n");
  for (const r of applied.report.results) {
    process.stdout.write(`- [${r.status}] ${r.kind}：${r.detail}\n`);
  }
  if (applied.staleFiles.length > 0) {
    process.stderr.write("文件已被外部修改，拒绝写入。\n");
    return 1;
  }
  if (!applied.ok) {
    process.stderr.write("验证未全部通过（skipped 不算通过），已回滚，未保留任何修改。\n");
    return 1;
  }
  process.stdout.write(`已写入 ${hit.finding.file}。\n`);
  return 0;
}

function cmdRulepacks(args: Args): number {
  const root = path.resolve(args.positional[0] ?? ".");
  const pubkeyPath = typeof args.flags["pubkey"] === "string" ? args.flags["pubkey"] : undefined;
  const publicKeyPem = pubkeyPath ? fs.readFileSync(pubkeyPath, "utf8") : undefined;
  const { packs } = compileAllPacks(root, publicKeyPem);
  if (args.cmd === "rulepacks" && args.positional[1] === "verify") {
    for (const p of packs) {
      process.stdout.write(`- ${p.source}（${p.pack.name}@${p.pack.version}）签名：${p.signatureStatus}\n`);
    }
    const bad = packs.filter((p) => p.signatureStatus === "unverified" && p.pack.signature);
    return bad.length > 0 ? 1 : 0;
  }
  if (packs.length === 0) {
    process.stdout.write("未发现规则包（rulepacks/*.json）。\n");
    return 0;
  }
  for (const p of packs) {
    process.stdout.write(
      `- ${p.source}：${p.pack.name}@${p.pack.version}（${p.pack.rules.length} 条规则，签名：${p.signatureStatus}）\n`,
    );
    for (const r of p.pack.rules) {
      process.stdout.write(`    · ${r.id} [${r.severity}] ${r.match.kind}\n`);
    }
  }
  return 0;
}

function cmdEvolve(args: Args): number {
  const root = path.resolve(args.positional[0] ?? ".");
  const journal = loadJournal(root);
  const weights = loadWeights(root);

  if (args.flags["rollback"] === true) {
    const after = rollbackWeights(root);
    process.stdout.write(`已回滚最近一批权重变更。当前权重：${JSON.stringify(after.weights)}\n`);
    return 0;
  }

  const changes = proposeWeightChanges(journal, weights);
  if (changes.length === 0) {
    process.stdout.write("无权重调整建议（信号不足或已收敛）。\n");
    return 0;
  }
  process.stdout.write("建议的权重 diff（影子运行，未生效）：\n");
  for (const c of changes) {
    process.stdout.write(`- ${c.ruleId}: ${c.from} → ${c.to}　${c.reason}\n`);
  }
  if (args.flags["apply"] !== true) {
    process.stdout.write("\n（未生效：确认后用 --apply --yes）\n");
    return 0;
  }
  if (args.flags["yes"] !== true) {
    process.stderr.write("--apply 需要同时显式 --yes 确认（护栏：不自动生效）。\n");
    return 2;
  }
  applyWeightChanges(root, changes);
  for (const c of changes) recordWeightChange(root, c);
  process.stdout.write(`已生效 ${changes.length} 条权重变更，可在 Journal 审计并用 --rollback 撤销。\n`);
  return 0;
}

function cmdMetrics(args: Args): number {
  const root = path.resolve(args.positional[0] ?? ".");
  const journal = loadJournal(root);
  process.stdout.write(`扫描记录 ${journal.snapshots.length} 条\n`);
  for (const [ruleId, stat] of Object.entries(journal.rules)) {
    process.stdout.write(`- ${ruleId}：提出 ${stat.proposed}，采纳 ${stat.accepted}，拒绝 ${stat.rejected}\n`);
  }
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  switch (args.cmd) {
    case "scan":
      return cmdScan(args);
    case "fix":
      return cmdFix(args);
    case "conventions":
      return cmdConventions(args);
    case "metrics":
      return cmdMetrics(args);
    case "eval":
      return await cmdEval(args);
    case "propose-llm":
      return await cmdProposeLlm(args);
    case "evolve":
      return cmdEvolve(args);
    case "rulepacks":
      return cmdRulepacks(args);
    case "":
    case "help":
    case "--help":
      process.stdout.write([
        "code-review —— 跨文件语义 + 项目约定驱动的代码审查器",
        "",
        "用法：",
        "  code-review scan [dir] [--format md|json] [--severity low|medium|high|critical]",
        "                      [--limit N] [--rule id,id] [--no-baseline] [--update-baseline]",
        "  code-review fix [dir] --rule refactor/magic-number [--write]",
        "  code-review conventions [dir]",
        "  code-review metrics [dir]",
        "  code-review eval [dir] --labels expected.json --format md|json [--force-rule id,id]",
        "  code-review propose-llm [dir] --finding <finding-id> [--write]",
        "      （LLM 提案：需 .reviewrc 显式开启 llm.allowRemote，验证 api-diff+typecheck+test）",
        "  code-review evolve [dir] [--apply --yes] [--rollback]  （v2 自进化：默认影子运行）",
        "  code-review rulepacks [dir] [--pubkey key.pem]   （v3 规则包：列出 / verify）",
        "",
      ].join("\n"));
      return 0;
    default:
      process.stderr.write(`未知命令：${args.cmd}\n`);
      return 2;
  }
}

main().then((code) => process.exit(code));
