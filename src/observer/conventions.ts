import fs from "node:fs";
import path from "node:path";
import type {
  Convention,
  ConventionClause,
  NamingPattern,
  NamingTarget,
} from "../types/facts.js";
import { toPosix } from "../util/paths.js";

/** 约定语气词：强制 */
const MUST_MARKERS = [
  "必须",
  "应该",
  "应当",
  "一律",
  "统一",
  "只能",
  "需使用",
  "请使用",
  "应使用",
  "要求",
];

/** 约定语气词：柔性（同样构成约定，但不含强制的禁用语义） */
const SOFT_MARKERS = ["使用", "放在", "放到", "存放", "放于", "命名为", "命名成"];

const NEG_MARKERS = ["禁止", "不得", "不允许", "不要", "严禁", "不能", "不可", "避免"];

const NAMING_PATTERNS: Array<{ pattern: NamingPattern; words: string[] }> = [
  { pattern: "camelCase", words: ["camelCase", "驼峰", "小驼峰"] },
  { pattern: "PascalCase", words: ["PascalCase", "大驼峰"] },
  { pattern: "UPPER_SNAKE_CASE", words: ["UPPER_SNAKE", "全大写", "大写下划线", "常量用大写"] },
  { pattern: "snake_case", words: ["snake_case", "下划线命名"] },
  { pattern: "kebab-case", words: ["kebab-case", "中划线", "短横线"] },
];

const NAMING_TARGETS: Array<{ target: NamingTarget; words: string[] }> = [
  { target: "function", words: ["函数", "方法", "function", "method"] },
  { target: "variable", words: ["变量", "variable"] },
  { target: "const", words: ["常量", "const"] },
  { target: "type", words: ["类型", "接口", "interface"] },
  { target: "file", words: ["文件名", "文件", "file"] },
  { target: "class", words: ["类", "组件", "class", "component"] },
];

function hasAny(text: string, words: string[]): boolean {
  return words.some((w) => text.includes(w));
}

function codeSpans(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/`([^`]+)`/g)) out.push(m[1]!.trim());
  return out;
}

/** 路径样 token。注意：不做末尾斜杠裁剪，`@/` 这类别名前缀必须保留原样。 */
function pathTokens(line: string): string[] {
  const out: string[] = [];
  for (const t of codeSpans(line)) {
    if (t.includes("/") && !out.includes(t)) out.push(t);
  }
  for (const m of line.matchAll(/(?:^|[\s(（])([.@~]?[\w.-]*(?:\/[\w.*{}-]+)+)/g)) {
    const t = m[1]!;
    if (t.includes("*") && !t.startsWith(".")) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;

/**
 * 单句推断。
 * 关键：一行文档里常同时出现「必须用 A，不要用 B」两种相反要求，
 * 所以调用方必须先按标点切句，每句单独判极性。
 */
function inferClause(segment: string): ConventionClause | null {
  const neg = hasAny(segment, NEG_MARKERS);
  const must = hasAny(segment, MUST_MARKERS) || hasAny(segment, SOFT_MARKERS);
  const spans = codeSpans(segment);
  const paths = pathTokens(segment);

  // A. 命名约定（命名句不会再被其它分支重复解释）
  if (hasAny(segment, ["命名", "naming", "叫法"])) {
    const pat = NAMING_PATTERNS.find((p) => hasAny(segment, p.words));
    const tgt = NAMING_TARGETS.find((t) => hasAny(segment, t.words));
    if (pat && tgt && !neg) {
      return { type: "require-naming", target: tgt.target, pattern: pat.pattern };
    }
    return null;
  }

  if (neg) {
    // B. 禁止某个符号
    const idents = spans.filter((s) => IDENTIFIER_RE.test(s) && !s.includes("/"));
    if (idents.length === 1 && paths.length === 0) {
      return { type: "forbid-symbol", symbol: idents[0]! };
    }
    // C. 禁止相对路径导入
    if (hasAny(segment, ["相对路径", "relative"])) {
      return { type: "forbid-import-prefix", prefix: "./" };
    }
    // D. 跨层依赖禁令
    if (paths.length >= 2) {
      return { type: "forbid-layer-edge", upper: paths[0]!, lower: paths[1]! };
    }
    // E. 禁止某个导入前缀
    if (hasAny(segment, ["导入", "import", "引用", "require"])) {
      const alias = aliasOf(spans, paths);
      if (alias) return { type: "forbid-import-prefix", prefix: alias };
    }
    return null;
  }

  if (!must) return null;

  // F. 要求使用某个导入前缀
  if (hasAny(segment, ["导入", "import", "引用", "require"])) {
    const alias = aliasOf(spans, paths);
    if (alias) return { type: "require-import-prefix", prefix: alias };
  }

  // G. 文件存放位置
  if (hasAny(segment, ["放在", "放到", "存放", "放于", "目录"])) {
    const dir = paths[0];
    if (dir) return { type: "require-file-location", dir };
  }

  return null;
}

function aliasOf(spans: string[], paths: string[]): string | undefined {
  const fromSpan = spans.find((s) => (s.startsWith("@") || s.startsWith("~")) && s.length > 1);
  if (fromSpan) return fromSpan;
  return paths.find((p) => (p.startsWith("@") || p.startsWith("~")) && p.length > 1);
}

const SENTENCE_SPLIT = /[，,。；;！!]/;

export function inferClauses(line: string): ConventionClause[] {
  const out: ConventionClause[] = [];
  const segments = line
    .split(SENTENCE_SPLIT)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const segment of segments) {
    const clause = inferClause(segment);
    if (clause) out.push(clause);
  }
  return out;
}

const CONVENTION_DOC_NAMES = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "CONVENTIONS.md",
  "README.md",
  ".cursorrules",
];

function collectConventionDocs(root: string): string[] {
  const out: string[] = [];
  for (const name of CONVENTION_DOC_NAMES) {
    const p = path.join(root, name);
    if (fs.existsSync(p)) out.push(p);
  }
  const ruleDirs = [path.join(root, ".cursor", "rules"), path.join(root, ".rules")];
  for (const dir of ruleDirs) {
    if (!fs.existsSync(dir)) continue;
    const walk = (d: string, depth: number) => {
      if (depth > 3) return;
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (/\.(md|mdc|txt)$/i.test(entry.name)) out.push(full);
      }
    };
    walk(dir, 0);
  }
  // docs/ 下只认「约定写下来的地方」，不认「讨论约定的地方」：
  // ADR / ROADMAP / DESIGN / 评测报告里的背景描述（如「曾经禁止过 X」）
  // 会被误读成现行约定，实测产生过 8 条假阳性。
  const conventionDirs = [path.join(root, "docs", "conventions"), path.join(root, "docs", "architecture")];
  for (const dir of conventionDirs) {
    if (!fs.existsSync(dir)) continue;
    const walk = (d: string, depth: number) => {
      if (depth > 3) return;
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (/\.md$/i.test(entry.name)) out.push(full);
      }
    };
    walk(dir, 0);
  }
  return out;
}

function makeConvention(
  source: string,
  line: number,
  quote: string,
  clause: ConventionClause,
  origin: "doc" | "config",
): Convention {
  const id = `conv:${source}:${line}:${clause.type}:${JSON.stringify(clause)}`;
  return { id, kind: clause.type, source, line, quote: quote.trim(), clause, origin };
}

/** 从项目文档中提取显式约定。 */
export function extractDocConventions(root: string): Convention[] {
  const out: Convention[] = [];
  for (const doc of collectConventionDocs(root)) {
    const rel = toPosix(path.relative(root, doc));
    let text: string;
    try {
      text = fs.readFileSync(doc, "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]!;
      const line = raw.trim();
      if (!line || line.startsWith("```")) continue;
      for (const clause of inferClauses(line)) {
        out.push(makeConvention(rel, i + 1, line, clause, "doc"));
      }
    }
  }
  return out;
}

/**
 * 从 tsconfig paths 提取「项目提供了别名」这一事实。
 * 注意：paths 只声明了别名可用，并不强制使用，因此标记为 inferred ——
 * 规则默认不据此报错，避免把「可用」误读成「必须」。
 */
export function extractTsconfigConventions(root: string): Convention[] {
  const p = path.join(root, "tsconfig.json");
  if (!fs.existsSync(p)) return [];
  const out: Convention[] = [];
  let parsed: any;
  try {
    const raw = fs.readFileSync(p, "utf8");
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    parsed = JSON.parse(stripped);
  } catch {
    return out;
  }
  const paths = parsed?.compilerOptions?.paths as Record<string, string[]> | undefined;
  if (!paths) return out;
  for (const alias of Object.keys(paths)) {
    const prefix = alias.replace(/\*$/, "");
    if (!prefix) continue;
    out.push(
      makeConvention(
        "tsconfig.json",
        0,
        `compilerOptions.paths: "${alias}" -> ${JSON.stringify(paths[alias])}`,
        { type: "require-import-prefix", prefix },
        "config",
      ),
    );
  }
  return out;
}

export function extractConventions(root: string): Convention[] {
  const doc = extractDocConventions(root);
  const cfg = extractTsconfigConventions(root);
  const seen = new Set<string>();
  const out: Convention[] = [];
  for (const c of [...cfg, ...doc]) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out;
}
