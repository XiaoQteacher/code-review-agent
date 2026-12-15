import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readRuleStat, type RuleStat } from "../src/journal.js";
import { sameRoot } from "../src/util/paths.js";
import { pythonBin } from "../src/util/python.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("小刺收口回归", () => {
  it("readRuleStat：只读自有属性，__proto__ 不命中 Object.prototype", () => {
    const rules = {
      "refactor/magic-number": { proposed: 3, accepted: 1, rejected: 0 },
    };
    expect(readRuleStat(rules, "refactor/magic-number")?.accepted).toBe(1);
    expect(readRuleStat(rules, "__proto__")).toBeUndefined();
    expect(readRuleStat(rules, "constructor")).toBeUndefined();
    expect(readRuleStat(rules, "prototype")).toBeUndefined();
    expect(readRuleStat(rules, "not-exist")).toBeUndefined();
  });

  it("readRuleStat：非对象的脏值视为无统计", () => {
    const dirty = { "a/b": "not-an-object" } as unknown as Record<string, RuleStat>;
    expect(readRuleStat(dirty, "a/b")).toBeUndefined();
  });

  it("sameRoot：Windows 下大小写不同的同一路径判为相同", () => {
    const p = path.join(projectRoot, "tests");
    expect(sameRoot(p, p.toUpperCase().replace("TESTS", "tests"))).toBe(true);
    expect(sameRoot(p, path.join(projectRoot, "src"))).toBe(false);
  });

  it("pythonBin：按退出码判定，返回的必须是候选解释器之一", () => {
    const bin = pythonBin();
    if (bin === null) {
      // 本机无 python：允许，但必须明确为 null（调用方据此 fail-closed）
      expect(bin).toBeNull();
    } else {
      expect(["python", "python3", "py"]).toContain(bin);
    }
  });

  it("CLI scan --pubkey 指向不存在的文件 → fail-closed 退出码 2", () => {
    let code = 0;
    try {
      execFileSync(
        process.execPath,
        ["--import", "tsx", path.join("src", "cli.ts"), "scan", path.join("tests", "fixtures", "sample-project"), "--pubkey", "no-such-pubkey.pem"],
        { cwd: projectRoot, stdio: "pipe", timeout: 120_000 },
      );
    } catch (err) {
      code = (err as { status?: number }).status ?? -1;
    }
    expect(code).toBe(2);
  });
});
