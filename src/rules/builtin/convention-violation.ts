import type { Convention, NamingPattern } from "../../types/facts.js";
import type { Evidence, RawFinding, Rule, RuleContext, Severity } from "../../types/rules.js";
import { coveredByLinter } from "../../config.js";
import { readSourceLine } from "../../util/source.js";

const NAMING_RE: Record<NamingPattern, RegExp> = {
  camelCase: /^[a-z][a-zA-Z0-9]*$/,
  PascalCase: /^[A-Z][a-zA-Z0-9]*$/,
  UPPER_SNAKE_CASE: /^[A-Z][A-Z0-9_]*$/,
  snake_case: /^[a-z][a-z0-9_]*$/,
  "kebab-case": /^[a-z][a-z0-9-]*$/,
};

const ESLINT_CANDIDATES: Record<string, string[]> = {
  "forbid-symbol": ["no-restricted-syntax", "no-restricted-globals", "no-restricted-properties", "no-console", "no-eval", "no-debugger", "no-require-imports"],
  "require-naming": ["camelcase", "@typescript-eslint/naming-convention"],
  "require-import-prefix": ["no-restricted-imports", "import/no-restricted-paths"],
  "forbid-import-prefix": ["no-restricted-imports", "import/no-restricted-paths"],
  "require-file-location": [],
};

const DEFAULT_SEVERITY: Record<string, Severity> = {
  "forbid-symbol": "high",
  "require-naming": "low",
  "require-import-prefix": "medium",
  "forbid-import-prefix": "medium",
  "require-file-location": "medium",
};

function evidenceOf(convention: Convention, root: string, file: string, line: number, note: string): Evidence[] {
  const docSource = convention.line > 0 ? `${convention.source}:${convention.line}` : convention.source;
  const out: Evidence[] = [
    {
      kind: "convention-doc",
      source: docSource,
      quote: convention.quote,
      note: convention.origin === "config" ? "项目配置中显式声明的约定" : "项目文档中显式写下的约定",
    },
  ];
  const code = readSourceLine(root, file, line);
  if (code) {
    out.push({
      kind: "cross-reference",
      source: `${file}:${line}`,
      quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
      note,
    });
  }
  return out;
}

export const conventionViolation: Rule = {
  meta: {
    id: "project/convention-violation",
    version: "1.0.0",
    languages: ["ts", "tsx", "js", "jsx"],
    category: "maintainability",
    defaultSeverity: "medium",
    autoFixable: false,
    maxPerInvocation: 8,
  },
  detect(ctx: RuleContext): RawFinding[] {
    const out: RawFinding[] = [];
    const { facts, config, root } = ctx;

    for (const convention of facts.conventions) {
      // 跨层规则由 layer-violation 规则负责，避免重复报告
      if (convention.clause.type === "forbid-layer-edge") continue;

      const clause = convention.clause;

      // tsconfig paths 只声明别名「可用」，不构成强制约定；除非项目显式开启
      if (convention.origin === "config" && clause.type === "require-import-prefix") {
        if (ctx.config.ruleOverrides["require-import-prefix"] !== true) continue;
      }

      // ESLint 门控：已被现有 lint 工具覆盖的类型默认不报
      const candidates = ESLINT_CANDIDATES[clause.type] ?? [];
      const covered = coveredByLinter(facts.linters, candidates);
      const forcedOn =
        config.ruleOverrides[conventionViolation.meta.id] === true ||
        config.ruleOverrides[clause.type] === true;
      const forcedOff =
        config.ruleOverrides[conventionViolation.meta.id] === false ||
        config.ruleOverrides[clause.type] === false;
      if (covered && !forcedOn) continue;
      if (forcedOff) continue;

      const severity = config.conventionSeverity[clause.type] ?? DEFAULT_SEVERITY[clause.type] ?? "medium";
      const confidence = convention.origin === "config" ? 0.85 : 0.9;

      switch (clause.type) {
        case "forbid-symbol": {
          const symbol = clause.symbol;
          const calls = facts.externalCalls.filter((c) => c.name === symbol);
          const decls = facts.symbols.filter((s) => s.name === symbol && s.callSites > 0);
          for (const call of calls) {
            out.push({
              category: "maintainability",
              severity,
              confidence,
              file: call.file,
              range: { start: { line: call.line, column: 0 }, end: { line: call.line, column: 0 } },
              evidence: evidenceOf(
                convention,
                root,
                call.file,
                call.line,
                `此处直接调用了被项目约定禁止的 ${symbol}，全项目共 ${calls.length} 处`,
              ),
              impact: `违反项目约定「不得使用 ${symbol}」（${convention.source}）：这些调用会绕过项目约定的封装路径，调试残留会进入生产日志`,
              fixability: "review-required",
            });
          }
          for (const decl of decls) {
            out.push({
              category: "maintainability",
              severity,
              confidence,
              file: decl.file,
              range: decl.range,
              evidence: evidenceOf(
                convention,
                root,
                decl.file,
                decl.range.start.line,
                `符号 ${symbol} 在本项目被定义并被引用 ${decl.callSites} 处`,
              ),
              impact: `违反项目约定「不得使用 ${symbol}」（${convention.source}）：该符号被 ${decl.callSites} 处引用，移除或改名需连带修改`,
              fixability: "review-required",
            });
          }
          break;
        }

        case "require-naming": {
          const pattern = NAMING_RE[clause.pattern];
          const targets = facts.symbols.filter((s) => {
            if (clause.target === "function") return s.kind === "function";
            if (clause.target === "class") return s.kind === "class" || s.isComponent;
            if (clause.target === "const") return s.kind === "constant";
            if (clause.target === "variable") return s.kind === "variable";
            if (clause.target === "type")
              return s.kind === "interface" || s.kind === "type" || s.kind === "enum";
            return false;
          });
          for (const sym of targets) {
            const bare = sym.name.split(".").pop()!;
            if (pattern.test(bare)) continue;
            out.push({
              category: "maintainability",
              severity,
              confidence,
              file: sym.file,
              range: sym.range,
              evidence: evidenceOf(
                convention,
                root,
                sym.file,
                sym.range.start.line,
                `命名 ${bare} 不符合 ${clause.pattern}，该符号被引用 ${sym.callSites} 处`,
              ),
              impact: `违反项目命名约定「${clause.target} 使用 ${clause.pattern}」（${convention.source}）：命名不一致会让全局搜索与自动重构失效`,
              // T-20/M3：无 fixer 不得标 safe（safe 会分数×1.2 且 explain 声称「可直接应用」）
              fixability: "manual",
            });
          }
          break;
        }

        case "require-import-prefix": {
          const prefix = clause.prefix;
          const relative = facts.modules.filter((m) => m.specifier.startsWith("./") || m.specifier.startsWith("../"));
          for (const m of relative) {
            if (m.to === m.specifier) continue;
            out.push({
              category: "maintainability",
              severity,
              confidence,
              file: m.file,
              range: { start: { line: m.line, column: 0 }, end: { line: m.line, column: 0 } },
              evidence: evidenceOf(
                convention,
                root,
                m.file,
                m.line,
                `此处使用相对路径 ${m.specifier}，约定要求使用 ${prefix} 前缀`,
              ),
              impact: `违反项目导入约定「必须使用 ${prefix} 前缀」（${convention.source}）：相对路径在目录调整时会大面积断链`,
              fixability: "manual",
            });
          }
          break;
        }

        case "forbid-import-prefix": {
          const prefix = clause.prefix;
          const hits = facts.modules.filter((m) => m.specifier.startsWith(prefix));
          for (const m of hits) {
            out.push({
              category: "maintainability",
              severity,
              confidence,
              file: m.file,
              range: { start: { line: m.line, column: 0 }, end: { line: m.line, column: 0 } },
              evidence: evidenceOf(
                convention,
                root,
                m.file,
                m.line,
                `此处使用了被禁止的导入前缀 ${prefix}`,
              ),
              impact: `违反项目导入约定「禁止使用 ${prefix}」（${convention.source}）：这条导入路径会绕开项目统一入口`,
              fixability: "review-required",
            });
          }
          break;
        }

        case "require-file-location": {
          const dir = clause.dir;
          const misplaced = facts.files.filter((f) => f.isTest && !f.dir.startsWith(dir));
          for (const f of misplaced) {
            out.push({
              category: "maintainability",
              severity,
              confidence,
              file: f.path,
              range: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
              evidence: evidenceOf(
                convention,
                root,
                f.path,
                1,
                `该测试文件不在约定目录 ${dir} 下`,
              ),
              impact: `违反项目目录约定「测试放在 ${dir}」（${convention.source}）：测试散落会让覆盖率统计与 CI 发现漏算`,
              fixability: "manual",
            });
          }
          break;
        }

        default:
          break;
      }
    }
    return out;
  },
};
