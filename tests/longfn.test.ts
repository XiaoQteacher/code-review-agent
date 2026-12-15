import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { observe } from "../src/observer/observer.js";
import { runRules } from "../src/rules/engine.js";
import { longFunction } from "../src/rules/builtin/long-function.js";
import { readReviewConfig } from "../src/config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/longfn");

describe("long-function 规则（T-13/H1 回归）", () => {
  it("detect 产出候选，且证据门槛不再把它们全部吞掉", () => {
    const config = readReviewConfig(root);
    const facts = observe({ root, config });
    const raw = longFunction.detect({ facts, root, config });
    expect(raw.length).toBeGreaterThan(0);
    expect(raw[0]!.evidence.some((e) => e.kind === "complexity")).toBe(true);

    const result = runRules([longFunction], { facts, root, config }, { limit: 10 });
    // 修复前：maintainability 门槛只收 convention-doc/cross-reference，候选 100% 被丢弃
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.droppedByEvidence).toBe(0);
  });
});
