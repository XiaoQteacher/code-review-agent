import { describe, expect, it } from "vitest";
import { compareFindings } from "../src/tools/verify-compare.js";

const sf = (ruleId: string) =>
  ({ finding: { ruleId } }) as never;

describe("verify_fix 同口径对比（T-18/H9）", () => {
  it("减少 → improved", () => {
    const r = compareFindings([sf("a"), sf("b")], [sf("a")]);
    expect(r.verdict).toBe("improved");
    expect(r.before).toBe(2);
    expect(r.after).toBe(1);
  });

  it("增加 → regressed（此前 verdict 没有这个分支）", () => {
    const r = compareFindings([sf("a")], [sf("a"), sf("b")]);
    expect(r.verdict).toBe("regressed");
  });

  it("持平 → no-change，且 per_rule 逐规则给出前后计数", () => {
    const r = compareFindings([sf("a"), sf("b")], [sf("b"), sf("a")]);
    expect(r.verdict).toBe("no-change");
    expect(r.perRule).toEqual([
      { ruleId: "a", before: 1, after: 1 },
      { ruleId: "b", before: 1, after: 1 },
    ]);
  });
});
