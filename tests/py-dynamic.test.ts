import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { observe } from "../src/observer/observer.js";
import { runRules } from "../src/rules/engine.js";
import { deadExport } from "../src/rules/builtin/dead-export.js";
import { readReviewConfig } from "../src/config.js";

/**
 * Python 动态引用边界测试（整改方案 §6）。
 * 已知限制见 ADR-017（名称出现次数近似）；本测试的立场是**宁漏勿误**：
 * 动态用法（getattr 字符串 / 注册表 / 装饰器注册）不得被当成死导出误报，
 * 同时用对照组锁定检出能力没有被放松。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/py-dynamic");

interface Scan {
  hits: string[];
  /** 被单规则封顶挤掉的数量：必须为 0，否则集合断言可能被 cap 掩盖成假通过 */
  droppedByCap: number;
}

function deadExportScan(): Scan {
  const config = readReviewConfig(root);
  const facts = observe({ root, config });
  const result = runRules([deadExport], { facts, root, config }, { limit: 100 });
  const hits = result.findings
    .filter((s) => s.finding.ruleId === "refactor/dead-export")
    .map((s) => `${s.finding.file}:${s.finding.range.start.line}`)
    .sort();
  const droppedByCap = result.stats.reduce((n, s) => n + s.droppedByCap, 0);
  return { hits, droppedByCap };
}

const deadExportHits = (): string[] => deadExportScan().hits;

describe("Python 动态引用边界（dead-export）", () => {
  it("期望报出的集合精确等于对照组，无额外误报", () => {
    // core.py:5 unused_import_target —— 对照组：直接 import 未使用，应报
    // droppedByCap=0 是防「封顶假通过」的护栏：cap=3 曾掩盖过误报（须直跑 detect 才暴露）
    const { hits, droppedByCap } = deadExportScan();
    expect(hits).toEqual(["core.py:5"]);
    expect(droppedByCap).toBe(0);
  });

  it("场景1：getattr(module, \"run\") 字符串调用不得被当成死导出（core.py:9）", () => {
    expect(deadExportHits()).not.toContain("core.py:9");
  });

  it("场景2：注册表间接使用 registry[\"handler\"] = process 不得被当成死导出（core.py:13）", () => {
    expect(deadExportHits()).not.toContain("core.py:13");
  });

  it("场景3：装饰器注册 @route 的处理函数不得被当成死导出（web.py:9）", () => {
    expect(deadExportHits()).not.toContain("web.py:9");
  });

  it("场景5对照组：直接调用的符号正常不报（core.py:1）", () => {
    expect(deadExportHits()).not.toContain("core.py:1");
  });

  it("场景6对照组：直接 import 但未使用的符号应报（core.py:5）", () => {
    expect(deadExportHits()).toContain("core.py:5");
  });

  it("场景4：动态导入后的属性调用不得被当成死导出（dynmod.py:1）", () => {
    // ast.Attribute 走查把 _module.dynamic_import_target() 计为引用，现状即安全；
    // 纯运行时拼接的动态调用仍是已知限制（ADR-017，见 expected.json 的 knownLimits）。
    expect(deadExportHits()).not.toContain("dynmod.py:1");
  });
});
