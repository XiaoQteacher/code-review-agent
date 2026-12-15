import fs from "node:fs";
import path from "node:path";

import type { Evidence, RawFinding, Rule, RuleContext } from "../types/rules.js";
import type { NamingPattern } from "../types/facts.js";
import { readSourceLine } from "../util/source.js";
import { RulePackSchema, type LoadedPack, type PackMatcher, type PackRule, type RulePack } from "./types.js";
import { verifyPackSignature } from "./signature.js";

const NAMING_RE: Record<NamingPattern, RegExp> = {
  camelCase: /^[a-z][a-zA-Z0-9]*$/,
  PascalCase: /^[A-Z][a-zA-Z0-9]*$/,
  UPPER_SNAKE_CASE: /^[A-Z][A-Z0-9_]*$/,
  snake_case: /^[a-z][a-z0-9_]*$/,
  "kebab-case": /^[a-z][a-z0-9-]*$/,
};

/** 从 root/rulepacks/*.json 加载规则包。 */
export function loadRulePacks(root: string, publicKeyPem?: string): LoadedPack[] {
  const dir = path.join(root, "rulepacks");
  if (!fs.existsSync(dir)) return [];
  const out: LoadedPack[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const full = path.join(dir, name);
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(full, "utf8"));
    } catch (err) {
      out.push({
        source: name,
        pack: emptyPack(name),
        signatureStatus: "unverified",
        invalidReason: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    const parsed = RulePackSchema.safeParse(raw);
    if (!parsed.success) {
      // 校验失败的包整体拒绝 —— 不做「部分加载」
      const reason = parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
        .join("；");
      out.push({ source: name, pack: emptyPack(name), signatureStatus: "unverified", invalidReason: `schema 校验失败：${reason}` });
      continue;
    }
    const pack = parsed.data;
    let signatureStatus: LoadedPack["signatureStatus"] = "unsigned";
    if (pack.signature) {
      signatureStatus =
        publicKeyPem && verifyPackSignature(pack, publicKeyPem, raw) ? "verified" : "unverified";
    }
    out.push({ source: name, pack, signatureStatus });
  }
  return out;
}

function emptyPack(name: string): RulePack {
  return { name, version: "0", languages: [], rules: [] };
}

function evidenceFor(
  ctx: RuleContext,
  file: string,
  line: number,
  note: string,
  metric: boolean,
): Evidence[] {
  const code = readSourceLine(ctx.root, file, line);
  const out: Evidence[] = [
    {
      kind: "cross-reference",
      source: `${file}:${line}`,
      quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
      note,
    },
  ];
  if (metric) {
    out.push({
      kind: "complexity",
      source: `${file}:${line}`,
      quote: code.length > 160 ? code.slice(0, 160) + "…" : code,
      note: "度量类约束（规则包声明的阈值）",
    });
  }
  return out;
}

function detectMatcher(
  matcher: PackMatcher,
  rule: PackRule,
  packName: string,
  ctx: RuleContext,
  languages: string[],
): RawFinding[] {
  const out: RawFinding[] = [];
  const { facts } = ctx;
  const base = {
    category: rule.category,
    severity: rule.severity,
    confidence: 0.8,
    impact: rule.impact,
    fixability: rule.fixability,
  };

  switch (matcher.kind) {
    case "forbid-symbol": {
      for (const call of facts.externalCalls) {
        if (call.name !== matcher.symbol) continue;
        out.push({
          ...base,
          file: call.file,
          range: { start: { line: call.line, column: 0 }, end: { line: call.line, column: 0 } },
          evidence: evidenceFor(ctx, call.file, call.line, `调用了规则包禁止的 ${matcher.symbol}`, false),
        });
      }
      break;
    }
    case "require-naming": {
      const pattern = NAMING_RE[matcher.pattern];
      for (const s of facts.symbols) {
        const matches =
          matcher.target === "function"
            ? s.kind === "function"
            : matcher.target === "class"
              ? s.kind === "class"
              : matcher.target === "const"
                ? s.kind === "constant"
                : matcher.target === "variable"
                  ? s.kind === "variable"
                  : s.kind === "interface" || s.kind === "type" || s.kind === "enum";
        if (!matches) continue;
        const bare = s.name.split(".").pop()!;
        if (pattern.test(bare)) continue;
        out.push({
          ...base,
          file: s.file,
          range: s.range,
          evidence: evidenceFor(
            ctx,
            s.file,
            s.range.start.line,
            `命名 ${bare} 不符合 ${matcher.pattern}（规则包 ${packName}）`,
            false,
          ),
        });
      }
      break;
    }
    case "forbid-import-prefix":
    case "require-import-prefix": {
      const want = matcher.kind === "require-import-prefix";
      for (const m of facts.modules) {
        const has = m.specifier.startsWith(matcher.prefix);
        if (want ? has : !has) continue;
        if (want && !m.specifier.startsWith("./") && !m.specifier.startsWith("../")) continue;
        out.push({
          ...base,
          file: m.file,
          range: { start: { line: m.line, column: 0 }, end: { line: m.line, column: 0 } },
          evidence: evidenceFor(
            ctx,
            m.file,
            m.line,
            want
              ? `使用了相对导入 ${m.specifier}，规则包要求 ${matcher.prefix} 前缀`
              : `使用了规则包禁止的前缀 ${matcher.prefix}`,
            false,
          ),
        });
      }
      break;
    }
    case "max-complexity":
    case "max-lines":
    case "max-params": {
      for (const s of facts.symbols) {
        if (s.complexity === 0) continue;
        const value =
          matcher.kind === "max-complexity"
            ? s.complexity
            : matcher.kind === "max-lines"
              ? s.lines
              : s.params;
        if (value <= matcher.value) continue;
        out.push({
          ...base,
          file: s.file,
          range: s.range,
          evidence: evidenceFor(
            ctx,
            s.file,
            s.range.start.line,
            `${s.name} 的 ${matcher.kind} = ${value}，超过规则包阈值 ${matcher.value}`,
            true,
          ),
        });
      }
      break;
    }
    case "forbid-layer-edge": {
      for (const m of facts.modules) {
        if (m.to === m.specifier) continue;
        const fromUpper = m.file.startsWith(matcher.upper + "/") || m.file === matcher.upper;
        const toLower = m.to.startsWith(matcher.lower + "/") || m.to === matcher.lower;
        if (!fromUpper || !toLower) continue;
        out.push({
          ...base,
          file: m.file,
          range: { start: { line: m.line, column: 0 }, end: { line: m.line, column: 0 } },
          evidence: evidenceFor(
            ctx,
            m.file,
            m.line,
            `${matcher.upper} 直接依赖 ${matcher.lower}（规则包 ${packName}）`,
            false,
          ),
        });
      }
      break;
    }
  }
  // 语言过滤（T-16/M3）：包声明的 languages 生效；文件不在事实里时放行
  return out.filter((f) => {
    const file = facts.files.find((x) => x.path === f.file);
    if (!file) return true;
    return languages.includes(file.language);
  });
}

/** 把规则包编译成引擎规则（meta.id = pack:<包名>/<规则id>）。 */
export function compileRulePack(loaded: LoadedPack): Rule[] {
  const { pack } = loaded;
  return pack.rules.map((rule) => ({
    meta: {
      id: `pack:${pack.name}/${rule.id}`,
      version: pack.version,
      languages: pack.languages,
      category: rule.category,
      defaultSeverity: rule.severity,
      autoFixable: false,
      maxPerInvocation: 5,
    },
    detect: (ctx: RuleContext) => detectMatcher(rule.match, rule, pack.name, ctx, pack.languages),
  }));
}

/** 受信公钥来源：环境变量指向的 PEM 文件 —— 属用户侧配置，绝不读被审仓库。 */
export function pubkeyFromEnv(): string | undefined {
  const p = process.env.CODE_REVIEW_RULEPACK_PUBKEY;
  if (!p) return undefined;
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    process.stderr.write(`[rulepacks] CODE_REVIEW_RULEPACK_PUBKEY 指向的文件不可读：${p}\n`);
    return undefined;
  }
}

export function compileAllPacks(root: string, publicKeyPem?: string): {
  packs: LoadedPack[];
  rules: Rule[];
} {
  const packs = loadRulePacks(root, publicKeyPem);
  // 签名纪律：带签名但验证未通过的包，规则一律不进引擎 ——
  // 否则篡改规则内容照样生效，签名就只是装饰（实测踩过）。
  // 2026-12-15（T-16/H6）：未提供公钥时必须显著警告，不得静默丢弃；非法包也必须可见。
  for (const p of packs) {
    if (p.invalidReason) {
      process.stderr.write(`[rulepacks] ${p.source} 已被拒绝：${p.invalidReason}\n`);
    } else if (p.pack.signature && !publicKeyPem) {
      process.stderr.write(`[rulepacks] ${p.source} 带签名但未提供公钥（--pubkey 或 CODE_REVIEW_RULEPACK_PUBKEY），其规则已被排除。\n`);
    }
  }
  const rules = packs
    .filter((p) => p.pack.rules.length > 0 && p.signatureStatus !== "unverified")
    .flatMap((p) => compileRulePack(p));
  return { packs, rules };
}
