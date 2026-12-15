import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 文档状态一致性（整改方案 §2.5）：
 * 公开文档里的完成度声明必须与可复现事实一致 ——
 * 过期的「待跑/待复测」与过度的「全套验证通过含对照组」都不允许再出现。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string): string => fs.readFileSync(path.join(root, p), "utf8");

const README = read("README.md");
const README_ZH = read("README.zh-CN.md");
const ROADMAP = read("docs/ROADMAP.md");

describe("README / ROADMAP 状态一致性", () => {
  it("不再包含过期的待执行状态（ROADMAP 旧文）", () => {
    expect(ROADMAP).not.toContain("待跑");
    expect(ROADMAP).not.toContain("修正后待复测");
    expect(ROADMAP).not.toContain("待用户通知后执行");
    expect(ROADMAP).not.toContain("待做");
  });

  it("不再把合成 fixture 的结果表述为全套验证通过", () => {
    expect(README).not.toContain("full verification suite green");
    expect(README_ZH).not.toContain("全套验证通过");
  });

  it("中英 README 状态段均标注真实仓库对照组 Pending", () => {
    expect(README).toContain("**Pending**");
    expect(README).toContain("eval-lint-demo.md");
    expect(README_ZH).toContain("Pending");
    expect(README_ZH).toContain("eval-lint-demo.md");
  });

  it("ROADMAP 含状态词汇表且当前总状态不含未达成项", () => {
    expect(ROADMAP).toContain("项目状态词汇表");
    expect(ROADMAP).toContain("Independently verified** 为 **Pending**");
  });

  // 公开测试数与 README 故意锁死：增删测试必须同步 README 与本断言，两处不一致即失败。
  it("74/74 测试声明在双语 README 中与测试命令并存", () => {
    expect(README).toContain("74/74 tests");
    expect(README_ZH).toContain("74/74 测试");
    expect(README).toContain("74 tests");
    expect(README_ZH).toContain("74 个测试");
  });
});
