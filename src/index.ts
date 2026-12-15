export * from "./types/facts.js";
export * from "./types/rules.js";
export { observe, type ObserveOptions } from "./observer/observer.js";
export { extractConventions } from "./observer/conventions.js";
export { RULES } from "./rules/index.js";
export { runRules, meetsEvidenceGate, EVIDENCE_REQUIREMENTS } from "./rules/engine.js";
export { scoreFinding, SEVERITY_WEIGHT, HISTORY_PRIOR_ALPHA } from "./rules/scoring.js";
export { readReviewConfig, readEslintFacts, coveredByLinter, DEFAULT_IGNORE } from "./config.js";
export { applyBaseline, baselineFromFindings, collectInlineIgnores, isInlineIgnored, loadBaseline, saveBaseline } from "./suppression.js";
export { loadJournal, recordScan, recordDecision, recordWeightChange } from "./journal.js";
export {
  loadWeights,
  saveWeights,
  proposeWeightChanges,
  applyWeightChanges,
  rollbackWeights,
  targetWeight,
  MIN_WEIGHT,
  MAX_WEIGHT,
  MAX_STEP,
} from "./evolution/weights.js";
export { resolveProvider, type LlmProvider, type LlmMessage } from "./llm/provider.js";
export { loadRulePacks, compileRulePack, compileAllPacks } from "./rulepacks/loader.js";
export { verifyPackSignature, signPackManifest, canonicalManifest } from "./rulepacks/signature.js";
export { RulePackSchema, PackRuleSchema, type RulePack, type PackRule } from "./rulepacks/types.js";
export { proposeLlmFix, buildPrompt, parseFullFile, LLM_VERIFY } from "./llm/proposer.js";
export { renderMarkdown, renderJson } from "./report/report.js";
export { applyEdits, unifiedDiff } from "./rewrite/diff.js";
export {
  structuralChecks,
  commandChecks,
  verifyAstEquivalence,
  verifyApiDiff,
} from "./rewrite/verify.js";
export { applyWithVerification } from "./rewrite/apply.js";
export { readSourceText, writeSourceText } from "./util/textio.js";
export { proposeMagicNumberFix } from "./rewrite/fixers/magic-number.js";
