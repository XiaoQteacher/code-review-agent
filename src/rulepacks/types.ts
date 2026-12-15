import { z } from "zod";
import type { Category, Fixability, Severity } from "../types/rules.js";

/**
 * v3 规则包 DSL：规则用**数据**声明（而不是代码），面向社区分发。
 * 与 v0 的代码规则包（Rule + detect 函数）并存：代码包负责复杂语义，
 * 声明式包负责「可配置的约定」。
 */

export const NamingPatternSchema = z.enum([
  "camelCase",
  "PascalCase",
  "UPPER_SNAKE_CASE",
  "snake_case",
  "kebab-case",
]);

export const NamingTargetSchema = z.enum([
  "function",
  "variable",
  "const",
  "type",
  "file",
  "class",
]);

export const PackMatcherSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("forbid-symbol"), symbol: z.string().min(1) }),
  z.object({
    kind: z.literal("require-naming"),
    target: NamingTargetSchema,
    pattern: NamingPatternSchema,
  }),
  z.object({ kind: z.literal("forbid-import-prefix"), prefix: z.string().min(1) }),
  z.object({ kind: z.literal("require-import-prefix"), prefix: z.string().min(1) }),
  z.object({ kind: z.literal("max-complexity"), value: z.number().int().positive() }),
  z.object({ kind: z.literal("max-lines"), value: z.number().int().positive() }),
  z.object({ kind: z.literal("max-params"), value: z.number().int().positive() }),
  z.object({
    kind: z.literal("forbid-layer-edge"),
    upper: z.string().min(1),
    lower: z.string().min(1),
  }),
]);

export const PackRuleSchema = z.object({
  id: z.string().min(1),
  category: z.enum(["correctness", "performance", "security", "maintainability"]),
  severity: z.enum(["critical", "high", "medium", "low"]),
  impact: z.string().min(1),
  fixability: z.enum(["safe", "review-required", "manual", "none"]).default("manual"),
  match: PackMatcherSchema,
});

export const LanguageSchema = z.enum(["ts", "tsx", "js", "jsx", "py"]);

export const RulePackSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  languages: z.array(LanguageSchema).min(1),
  description: z.string().optional(),
  rules: z.array(PackRuleSchema).min(1),
  signature: z
    .object({
      alg: z.literal("ed25519"),
      keyId: z.string().min(1),
      sig: z.string().min(1),
    })
    .optional(),
});

export type PackMatcher = z.infer<typeof PackMatcherSchema>;
export type PackRule = z.infer<typeof PackRuleSchema>;
export type RulePack = z.infer<typeof RulePackSchema>;

export interface LoadedPack {
  source: string;
  pack: RulePack;
  /** 签名状态：无签名 / 已验证 / 签名存在但未验证（缺公钥或验证失败） */
  signatureStatus: "unsigned" | "verified" | "unverified";
  /** JSON 解析或 schema 校验失败的原因（存在即整包被拒绝，不是有效的本地开发包） */
  invalidReason?: string;
}

export type { Category, Fixability, Severity };
