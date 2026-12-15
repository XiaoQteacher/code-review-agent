import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { inferClauses } from "../src/observer/conventions.js";
import { meetsEvidenceGate, runRules } from "../src/rules/engine.js";
import { historyFactor, scoreFinding } from "../src/rules/scoring.js";
import { findingFingerprint, collectInlineIgnores, isInlineIgnored } from "../src/suppression.js";
import { readEslintFacts, coveredByLinter } from "../src/config.js";
import { matchOverlap } from "../src/tools/eval.js";
import { proposeMagicNumberFix } from "../src/rewrite/fixers/magic-number.js";
import { unifiedDiff } from "../src/rewrite/diff.js";
import { verifyAstEquivalence } from "../src/rewrite/verify.js";
import { magicNumber, isSemanticPosition } from "../src/rules/builtin/magic-number.js";
import type { EvidenceKind, RawFinding, Rule } from "../src/types/rules.js";

const pos = { line: 1, column: 0 };

function raw(category: RawFinding["category"], kind: EvidenceKind, file = "a.ts"): RawFinding {
  return {
    category,
    severity: "medium",
    confidence: 1,
    file,
    range: { start: pos, end: pos },
    evidence: [{ kind, source: "doc.md:1", quote: "q", note: "n" }],
    impact: "i",
    fixability: "manual",
  };
}

describe("约定提取：分句判极性", () => {
  it("一行里相反的要求必须拆开分别判断极性", () => {
    expect(inferClauses("必须使用 `@/` 别名导入模块，不要使用相对路径。")).toEqual([
      { type: "require-import-prefix", prefix: "@/" },
      { type: "forbid-import-prefix", prefix: "./" },
    ]);
  });

  it("禁止某个符号", () => {
    expect(inferClauses("禁止使用 `console.log` 做调试输出。")).toEqual([
      { type: "forbid-symbol", symbol: "console.log" },
    ]);
  });

  it("命名约定需要同时命中命名风格与作用对象", () => {
    expect(inferClauses("常量使用 UPPER_SNAKE_CASE 命名。")).toEqual([
      { type: "require-naming", target: "const", pattern: "UPPER_SNAKE_CASE" },
    ]);
    expect(inferClauses("命名要统一。")).toEqual([]);
  });

  it("跨层依赖禁令取先出现的目录为上层", () => {
    expect(inferClauses("`src/ui` 不得直接依赖 `src/data`。")).toEqual([
      { type: "forbid-layer-edge", upper: "src/ui", lower: "src/data" },
    ]);
  });

  it("没有约定语气词的普通陈述不产生约定", () => {
    expect(inferClauses("这个项目用 TypeScript 写的。")).toEqual([]);
  });
});

describe("证据门槛：填不满证据栏的候选直接丢弃", () => {
  it("correctness 必须有可达路径证据", () => {
    expect(meetsEvidenceGate(raw("correctness", "cross-reference"))).toBe(false);
    expect(meetsEvidenceGate(raw("correctness", "call-path"))).toBe(true);
  });

  it("performance 必须有复杂度证据", () => {
    expect(meetsEvidenceGate(raw("performance", "cross-reference"))).toBe(false);
    expect(meetsEvidenceGate(raw("performance", "complexity"))).toBe(true);
  });

  it("maintainability 需要项目约定、跨文件引用或复杂度其一", () => {
    // 2026-12-15（T-13/H1）：complexity 放行 —— 否则 long-function 这类纯度量规则被门槛整体吞掉
    expect(meetsEvidenceGate(raw("maintainability", "complexity"))).toBe(true);
    expect(meetsEvidenceGate(raw("maintainability", "convention-doc"))).toBe(true);
    expect(meetsEvidenceGate(raw("maintainability", "cross-reference"))).toBe(true);
    expect(meetsEvidenceGate({ ...raw("maintainability", "call-path") })).toBe(false);
  });

  it("规则引擎按门槛过滤并统计丢弃量", () => {
    const rule: Rule = {
      meta: {
        id: "t/x",
        version: "1",
        languages: ["ts"],
        category: "correctness",
        defaultSeverity: "medium",
        autoFixable: false,
      },
      detect: () => [raw("correctness", "cross-reference"), raw("correctness", "call-path")],
    };
    const result = runRules([rule], { facts: {} as never, root: ".", config: {} as never }, { limit: 10 });
    expect(result.droppedByEvidence).toBe(1);
    expect(result.findings.length).toBe(1);
  });
});

describe("打分：冷启动不降权、采纳率带收缩先验", () => {
  it("没有历史数据时因子为 1", () => {
    expect(historyFactor(undefined)).toBe(1);
    expect(historyFactor({ proposed: 0, accepted: 0, rejected: 0 })).toBe(1);
  });

  it("反复被拒绝的规则会被降权，但有下限", () => {
    const f = historyFactor({ proposed: 10, accepted: 0, rejected: 10 });
    expect(f).toBeLessThan(1);
    expect(f).toBeGreaterThanOrEqual(0.7);
  });

  it("分数可拆解成各因子", () => {
    const s = scoreFinding({
      id: "x",
      ruleId: "x",
      ruleVersion: "1",
      category: "maintainability",
      severity: "medium",
      confidence: 1,
      file: "a.ts",
      range: { start: pos, end: pos },
      evidence: [{ kind: "convention-doc", source: "d.md:1", quote: "q", note: "n" }],
      impact: "i",
      fixability: "manual",
    });
    expect(s.total).toBeGreaterThan(0);
    expect(s.severityWeight).toBeGreaterThan(0);
  });
});

describe("选取顺序：严格按分数排序", () => {
  const mk = (
    id: string,
    severity: "critical" | "high" | "medium" | "low",
    files: string[],
  ): Rule => ({
    meta: {
      id,
      version: "1",
      languages: ["ts"],
      category: "maintainability",
      defaultSeverity: severity,
      autoFixable: false,
    },
    detect: () =>
      files.map((file) => ({
        category: "maintainability" as const,
        severity,
        confidence: 1,
        file,
        range: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
        evidence: [{ kind: "cross-reference" as const, source: "d.md:1", quote: "", note: "" }],
        impact: id,
        fixability: "manual" as const,
      })),
  });

  const ctx = { facts: {} as never, root: ".", config: {} as never };

  it("输出保持全局按分数降序，而不是按规则插入顺序", () => {
    const result = runRules(
      [mk("t/low", "low", ["a.ts"]), mk("t/high", "critical", ["b.ts"])],
      ctx,
      { limit: 10 },
    );
    expect(result.findings.map((f) => f.finding.ruleId)).toEqual(["t/high", "t/low"]);
  });

  it("规则自限产量：单条规则最多产出 maxPerInvocation 条", () => {
    const many = Array.from({ length: 8 }, (_, i) => `f${i}.ts`);
    const base = mk("t/many", "critical", many);
    const capped: Rule = { ...base, meta: { ...base.meta, maxPerInvocation: 3 } };
    const result = runRules([capped, mk("t/other", "low", ["x.ts"])], ctx, { limit: 10 });
    expect(result.findings.filter((f) => f.finding.ruleId === "t/many").length).toBe(3);
    expect(result.findings.some((f) => f.finding.ruleId === "t/other")).toBe(true);
  });

  it("不为了规则多样性重排分数：低分发现不会插到高分前面", () => {
    const result = runRules(
      [mk("t/many", "critical", ["a.ts", "b.ts", "c.ts"]), mk("t/low", "low", ["z.ts"])],
      ctx,
      { limit: 2 },
    );
    expect(result.findings.map((f) => f.finding.severity)).toEqual(["critical", "critical"]);
  });

  it("历史采纳率在排序阶段就生效", () => {
    const result = runRules(
      [mk("t/rejected", "medium", ["a.ts"]), mk("t/liked", "medium", ["b.ts"])],
      ctx,
      {
        limit: 10,
        historyOf: (ruleId) =>
          ruleId === "t/rejected"
            ? { proposed: 20, accepted: 0, rejected: 20 }
            : { proposed: 20, accepted: 20, rejected: 0 },
      },
    );
    expect(result.findings[0]!.finding.ruleId).toBe("t/liked");
  });
});

describe("ESLint 事实源：数组形式规则配置也算启用", () => {
  it("解析 [\"error\", {...}] 形式与 \"error\" 形式", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-eslint-"));
    fs.writeFileSync(
      path.join(dir, "eslint.config.js"),
      "export default [{ rules: { \"no-magic-numbers\": \"error\", \"no-restricted-syntax\": [\"error\", {}] } }];\n",
      "utf8",
    );
    const linters = readEslintFacts(dir);
    expect(linters.length).toBe(1);
    expect(linters[0]!.enabledRules).toContain("no-magic-numbers");
    expect(linters[0]!.enabledRules).toContain("no-restricted-syntax");
    // 已覆盖判定：门控生效
    expect(coveredByLinter(linters, ["no-magic-numbers"])).toBeTruthy();
    expect(coveredByLinter(linters, ["import/order"])).toBeUndefined();
  });
});

describe("噪音治理：行内抑制与基线指纹", () => {
  it("review-ignore 注释命中对应规则", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-ignore-"));
    fs.writeFileSync(path.join(dir, "a.ts"), "// review-ignore: refactor/magic-number -- 临时豁免\nconst x = 3600;\n", "utf8");
    const entries = collectInlineIgnores(dir, ["a.ts"]);
    expect(entries.length).toBe(1);
    expect(entries[0]!.ruleId).toBe("refactor/magic-number");
    expect(entries[0]!.line).toBe(2);
  });

  it("基线指纹在行号漂移后保持稳定", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-baseline-"));
    fs.writeFileSync(path.join(dir, "a.ts"), "const x = 1;\n", "utf8");
    const mk = (line: number) => ({
      id: "x",
      ruleId: "r/x",
      ruleVersion: "1",
      category: "maintainability" as const,
      severity: "medium" as const,
      confidence: 1,
      file: "a.ts",
      range: { start: { line, column: 0 }, end: { line, column: 0 } },
      evidence: [{ kind: "cross-reference" as const, source: "a.ts:1", quote: "", note: "" }],
      impact: "i",
      fixability: "manual" as const,
    });
    const before = findingFingerprint(dir, mk(1));
    fs.writeFileSync(path.join(dir, "a.ts"), "\nconst x = 1;\n", "utf8");
    const after = findingFingerprint(dir, mk(2));
    expect(after).toBe(before);
  });
});

describe("魔法数字门槛：只报阈值与语义位置，有名字的不报", () => {
  const lit = (
    value: string,
    contextName: string | undefined,
    inCondition: boolean,
    line = 1,
  ) => ({
    file: "a.py",
    value,
    start: 0,
    end: 1,
    line,
    contextName,
    inCondition,
    scope: "f",
  });

  const run = (lits: ReturnType<typeof lit>[]) => {
    const rule = magicNumber;
    return rule.detect({
      facts: { numericLiterals: lits, linters: [] } as never,
      root: ".",
      config: { ruleOverrides: {} } as never,
    });
  };

  it("语义位置精确匹配：calibrate 里的 rate 不算，sleep/after 算", () => {
    expect(isSemanticPosition("calibrate")).toBe(false);
    expect(isSemanticPosition("generate_account")).toBe(false);
    expect(isSemanticPosition("root.after")).toBe(true);
    expect(isSemanticPosition("setTimeout")).toBe(true);
    expect(isSemanticPosition("time.sleep")).toBe(true);
    expect(isSemanticPosition("root.minsize")).toBe(false);
    expect(isSemanticPosition(undefined)).toBe(false);
  });

  it("阈值语境才报：if 体内的时间常量不是阈值", () => {
    const out = run([lit("4000", "build_ui", false), lit("10", undefined, true)]);
    expect(out.length).toBe(1);
    expect(out[0]!.range.start.line).toBe(1);
  });

  it("有名字的数值不报（由事实层保证）；语义位置单独报", () => {
    const out = run([lit("0.4", "sleep", false), lit("3600", "calibrate", false)]);
    expect(out.length).toBe(1);
    expect(out[0]!.impact).toContain("sleep");
  });
});

describe("对照组覆盖判定：按命中位置，不按配置写法", () => {
  it("同文件同行才算覆盖；换行或换规则都不算", () => {
    const findings = [
      { ruleId: "refactor/magic-number", file: "src/a.js", line: 10 },
      { ruleId: "refactor/dead-export", file: "src/b.js", line: 5 },
    ];
    const hits = [
      { ruleId: "no-magic-numbers", file: "src/a.js", line: 11 },
      { ruleId: "no-unused-vars", file: "src/b.js", line: 5 },
    ];
    const r = matchOverlap(findings, hits);
    expect(r.covered).toBe(1);
    expect(r.unique).toBe(1);
  });

  it("配置里开着规则但没命中任何位置，不构成覆盖", () => {
    const findings = [{ ruleId: "refactor/magic-number", file: "src/a.js", line: 10 }];
    const r = matchOverlap(findings, []);
    expect(r.covered).toBe(0);
    expect(r.unique).toBe(1);
  });
});

describe("提取常量的插入点", () => {
  it("无 import 的文件常量插在文件开头，绝不顺延进首行函数体", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-insert-"));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "src", "w.js"),
      "export function render() {\n  setTimeout(() => {}, 3600);\n}\n",
      "utf8",
    );
    const facts = {
      files: [
        {
          path: "src/w.js",
          language: "js",
          hash: "x",
          lines: 3,
          isTest: false,
          dir: "src",
          afterImportsOffset: 0,
        },
      ],
      numericLiterals: [
        {
          file: "src/w.js",
          value: "3600",
          start: 33,
          end: 37,
          line: 2,
          contextName: "setTimeout",
          scope: "render",
          inCondition: false,
        },
      ],
    } as never;
    const byFile = proposeMagicNumberFix(dir, facts);
    const edits = byFile.get("src/w.js")!;
    const insert = edits.find((e) => e.start === e.end)!;
    // 锚点为 0：插入位置就是 0（文件开头），而不是第 1 行行尾
    expect(insert.start).toBe(0);
  });
});

describe("改写通道：diff 与统一验证", () => {
  it("行内替换要呈现为 -旧行 / +新行", () => {
    const before = "a\nb\nc\n";
    const diff = unifiedDiff("f.ts", before, [
      { file: "f.ts", start: 2, end: 3, newText: "X", note: "n" },
    ]);
    expect(diff).toContain("-b");
    expect(diff).toContain("+X");
  });

  it("公开 API 变化会被验证拦下", () => {
    const r = verifyAstEquivalence("f.ts", "export function a() { return 1; }\n", "export function b() { return 1; }\n");
    expect(r.status).toBe("fail");
  });

  it("提取常量这类机械变换能通过验证", () => {
    const before = "export function a() { const x = 3600; return x; }\n";
    const after = "const T = 3600;\nexport function a() { const x = T; return x; }\n";
    expect(verifyAstEquivalence("f.ts", before, after).status).toBe("pass");
  });
});
