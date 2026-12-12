import fs from "node:fs";
import path from "node:path";
import type { LayerDef, LinterFact } from "./types/facts.js";
import type { Severity } from "./types/rules.js";
import { toPosix } from "./util/paths.js";

export interface VerifyCommands {
  typecheck?: string;
  test?: string;
}

export interface ReviewConfig {
  /** LLM 提案层（ADR-011：本地优先，allowRemote 需显式开启） */
  llm: {
    endpoint?: string;
    model?: string;
    envKey?: string;
    allowRemote?: boolean;
  };
  ignore: string[];
  /** ruleId -> 是否强制启用（true 覆盖 ESLint 门控，false 强制关闭） */
  ruleOverrides: Record<string, boolean>;
  layers: LayerDef[];
  /** "upper>lower"，表示上层不得直接依赖下层 */
  layerRules: string[];
  verify: VerifyCommands;
  maxFindings: number;
  conventionSeverity: Record<string, Severity>;
}

export const DEFAULT_IGNORE = [
  "node_modules/**",
  "dist/**",
  "build/**",
  "out/**",
  "coverage/**",
  ".git/**",
  ".next/**",
  "vendor/**",
  "**/*.min.js",
  "**/*.d.ts",
  "**/migrations/**",
  "**/__snapshots__/**",
  "**/__fixtures__/**",
  "**/*.snap",
  "**/fixtures/**",
  "**/generated/**",
  "**/__generated__/**",
];

export const DEFAULT_CONFIG: ReviewConfig = {
  llm: {},
  ignore: DEFAULT_IGNORE,
  ruleOverrides: {},
  layers: [],
  layerRules: [],
  verify: {},
  maxFindings: 10,
  conventionSeverity: {},
};

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp("^" + pattern + "$");
}

export function matchesAny(relPath: string, patterns: string[]): boolean {
  return patterns.some((p) => globToRegExp(p).test(relPath));
}

const REVIEW_CONFIG_FILES = [".reviewrc", ".reviewrc.json", "review.json"];

export function readReviewConfig(root: string): ReviewConfig {
  const cfg: ReviewConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  for (const name of REVIEW_CONFIG_FILES) {
    const p = path.join(root, name);
    if (!fs.existsSync(p)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<ReviewConfig>;
      if (raw.llm) cfg.llm = { ...cfg.llm, ...raw.llm };
      if (Array.isArray(raw.ignore)) cfg.ignore = [...cfg.ignore, ...raw.ignore];
      if (raw.ruleOverrides) cfg.ruleOverrides = { ...cfg.ruleOverrides, ...raw.ruleOverrides };
      if (Array.isArray(raw.layers)) cfg.layers = raw.layers;
      if (Array.isArray(raw.layerRules)) cfg.layerRules = raw.layerRules;
      if (raw.verify) cfg.verify = { ...cfg.verify, ...raw.verify };
      if (typeof raw.maxFindings === "number") cfg.maxFindings = raw.maxFindings;
      if (raw.conventionSeverity) {
        cfg.conventionSeverity = { ...cfg.conventionSeverity, ...raw.conventionSeverity };
      }
    } catch {
      /* 配置损坏时退回默认，不阻断扫描 */
    }
    break;
  }
  return cfg;
}

const ESLINT_CONFIG_FILES = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  ".eslintrc.json",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.yml",
  ".eslintrc.yaml",
];

const OFF_VALUES = new Set(["off", "0", "false"]);

function collectFromRulesObject(rules: Record<string, unknown>, out: Set<string>): void {
  for (const [name, value] of Object.entries(rules)) {
    if (OFF_VALUES.has(String(value).toLowerCase())) continue;
    out.add(name);
  }
}

/** 尽力解析 ESLint 配置，提取已启用的规则名。解析不了就返回空集（宁可漏判门控，不可误关）。 */
export function readEslintFacts(root: string): LinterFact[] {
  for (const name of ESLINT_CONFIG_FILES) {
    const p = path.join(root, name);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    const rules = new Set<string>();
    if (name.endsWith(".json") || name === ".eslintrc") {
      try {
        const parsed = JSON.parse(text) as { rules?: Record<string, unknown> };
        if (parsed.rules) collectFromRulesObject(parsed.rules, rules);
      } catch {
        /* 解析失败退化为正则 */
        for (const m of text.matchAll(/"([@\w/-]+)"\s*:\s*"(error|warn)"/g)) {
          rules.add(m[1]!);
        }
      }
    } else {
      // 规则值可能是 "error" / "warn"，也可能是 ["error", {...}] / [2, {...}]
      for (const m of text.matchAll(
        /["']?([@\w][\w/-]*)["']?\s*:\s*(?:["'](error|warn)["']|\[\s*["']?(?:error|warn|0|1|2)["']?)/g,
      )) {
        rules.add(m[1]!);
      }
    }
    return [{ tool: "eslint", enabledRules: [...rules], configPath: toPosix(name) }];
  }
  return [];
}

/** 该规则类型是否已被现有 lint 工具覆盖 —— 已覆盖则默认不报，避免噪音重复。 */
export function coveredByLinter(facts: LinterFact[], candidates: string[]): string | undefined {
  for (const linter of facts) {
    const enabled = new Set(linter.enabledRules);
    const bases = new Set(linter.enabledRules.map((r) => r.split("/").pop()!));
    for (const c of candidates) {
      if (enabled.has(c) || bases.has(c.split("/").pop()!)) return `${linter.tool}:${c}`;
    }
  }
  return undefined;
}
