import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { recordScan, saveJournal } from "../src/journal.js";
import { conventionViolation } from "../src/rules/builtin/convention-violation.js";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("只读安全（T-19/M1）", () => {
  it("journal 写入失败（只读/路径不可写）不得抛出", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "journal-ro-"));
    tmpDirs.push(dir);
    const fileAsRoot = path.join(dir, "not-a-dir");
    fs.writeFileSync(fileAsRoot, "x", "utf8");
    expect(() =>
      saveJournal(fileAsRoot, { version: 1, snapshots: [], rules: {} }),
    ).not.toThrow();
    expect(() =>
      recordScan(fileAsRoot, {
        at: new Date().toISOString(),
        revision: "r",
        revisionKind: "content-hash",
        files: 1,
        findings: 0,
        byRule: {},
      }),
    ).not.toThrow();
  });
});

describe("fixability 语义（T-20/M3）", () => {
  it("无 fixer 的约定子句不得标 safe（会分数×1.2 且 explain 声称可直接应用）", () => {
    const facts = {
      conventions: [
        {
          id: "c1",
          kind: "require-naming",
          source: "AGENTS.md",
          line: 3,
          quote: "函数必须使用 camelCase 命名",
          clause: { type: "require-naming", target: "function", pattern: "camelCase" },
          origin: "doc",
        },
      ],
      symbols: [
        {
          id: "s1",
          name: "BadName",
          kind: "function",
          file: "src/a.ts",
          range: { start: { line: 1, column: 0 }, end: { line: 5, column: 0 } },
          exported: true,
          signature: "function BadName()",
          complexity: 1,
          lines: 5,
          params: 0,
          callSites: 1,
          refsAnalyzed: true,
          isComponent: false,
          bodyHash: "",
          bodyLines: 4,
        },
      ],
      linters: [],
      modules: [],
      files: [],
      externalCalls: [],
      numericLiterals: [],
      anyUsages: [],
      awaitSites: [],
    } as never;
    const config = { ruleOverrides: {}, conventionSeverity: {} } as never;
    const out = conventionViolation.detect({ facts, root: ".", config });
    expect(out.length).toBeGreaterThan(0);
    expect(out[0]!.fixability).toBe("manual");
  });
});
