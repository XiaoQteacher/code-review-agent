import { describe, expect, it } from "vitest";
import { verifyApiDiff, verifyAstEquivalence } from "../src/rewrite/verify.js";
import { pythonBin } from "../src/util/python.js";

describe("验证通道 fail-closed（T-14/H2）", () => {
  it("正常 TS 前后等价 → pass（不误伤）", () => {
    const text = "export function f(): number {\n  return 1;\n}\n";
    expect(verifyAstEquivalence("a.ts", text, text).status).toBe("pass");
  });

  it("语法损坏的补丁 → fail，不得进入表面比较", () => {
    const before = "export function f(): number {\n  return 1;\n}\n";
    const after = "export function f( {\n  return ;\n}\n";
    expect(verifyAstEquivalence("a.ts", before, after).status).toBe("fail");
    expect(verifyApiDiff("a.ts", before, after).status).toBe("fail");
  });

  it("Python 补丁语法损坏 → fail（此前 null 被当空表面，可能假通过）", () => {
    const before = "def f():\n    return 1\n";
    const after = "def f(:\n    return 1\n";
    expect(verifyAstEquivalence("a.py", before, after).status).toBe("fail");
    expect(verifyApiDiff("a.py", before, after).status).toBe("fail");
  });

  const itPy = pythonBin() ? it : it.skip;
  itPy("Python 正常前后等价 → pass（python 可用时）", () => {
    const text = "def f():\n    return 1\n";
    expect(verifyAstEquivalence("a.py", text, text).status).toBe("pass");
  });
});
