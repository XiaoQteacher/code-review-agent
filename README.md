# code-review-agent

> **Evidence-driven code intelligence.** Turn code review from *"a human reads the code and finds problems"* into *"the machine finds problems structurally and proposes machine-verifiable fixes"*.
>
> **English** | [中文](README.zh-CN.md)

![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A520-5FA04E?style=flat-square&logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-8_tools-8A2BE2?style=flat-square)
![Tests](https://img.shields.io/badge/tests-74%2F74%20passing-2E7D32?style=flat-square)

---

## 1. The problem this tool exists to solve

Most AI code review tools answer a question nobody asked: *"is this code good?"* Their output is a wall of opinions — *"this should be refactored"*, *"consider extracting a helper"*, *"this looks fragile"*. Three things go wrong, every time:

| Failure mode | What the reviewer actually gets | Why it fails in production |
|---|---|---|
| **Opinion without evidence** | A vague recommendation | The reader has no way to judge whether to act, so they ignore it |
| **Opinion without a fix** | A description of a problem | The user still has to do the work, so the tool saved nothing |
| **Noise** | `use const here`, `add a comment` | Users disable the tool on the second run — and lose the signal with it |

This tool is built around the opposite contract: **every finding must carry a verifiable evidence chain, every proposed fix must pass machine checks before it can land, and anything that cannot be proven is discarded rather than reported.**

## 2. Positioning: complementary to ESLint, not competing with it

Re-implementing the linter ecosystem is a losing game — hundreds of style rules are already well covered. So this project refuses to compete there and instead draws a hard line of responsibility:

| | ESLint | code-review-agent |
|---|---|---|
| **Whether to report** | Decided by project config; rule types already covered are **not re-reported here** | Exclusive ground: project conventions, cross-layer calls, duplicate code, dead exports, missing tests |
| **How to fix** | Not provided | A unified diff per finding, **or** an explicit statement of why it cannot be fixed automatically |
| **Evidence shape** | Rule hit | Evidence chain + explainable ranking + historical adoption rate |
| **Trust model** | Trust the linter | Fail-closed: unverified is refused, not warned about |

- **We do**: findings that need cross-file / cross-layer reasoning, that require reading the project's *own* written conventions, and that can be closed with a machine-verifiable change.
- **We do not**: style linting, dependency CVE scanning, SAST, or aesthetic suggestions. Ever.
- **Relationship with ESLint**: its config and results are consumed as a *fact source*, never reimplemented. If ESLint already covers a rule type, this tool stands down by default.

## 3. Architecture — four layers, one direction of trust

```mermaid
flowchart LR
  subgraph Obs[Observer · facts only]
    O1[ts-morph symbol table]
    O2[cross-file reference graph]
    O3[module dependency edges]
    O4[convention extraction]
    O5[ESLint config and results]
    O6[Python adapter · stdlib ast]
  end
  subgraph Jud[Judge · deterministic]
    J1[evidence gate]
    J2[9 built-in rules]
    J3[rule packs · JSON DSL]
    J4[explainable scoring]
    J5[global score ordering]
  end
  subgraph Rew[Rewriter · verified changes]
    R1[deterministic codemod]
    R2[ast-equivalence / api-diff]
    R3[typecheck / test on disk]
    R4[write → verify → rollback]
  end
  subgraph Mem[Journal · memory]
    M1[scan snapshots]
    M2[adoption / rejection]
    M3[weight changes · rollback]
  end
  Obs --> Jud --> Rew
  Jud -. history factor .-> Mem
  Mem -. weighted ranking .-> Jud
```

| Layer | Responsibility | Hard rule |
|---|---|---|
| **Observer** | Parse sources, symbols, references, dependencies, conventions, linter facts | Produces **facts only** — never judgments |
| **Judge** | Facts + rules + project conventions → structured findings | Candidates that cannot fill the evidence bar are **dropped, not softened** |
| **Rewriter** | Produce a patch, then have the framework verify it | The **framework** decides success; rules never judge their own output |
| **Journal** | Scan snapshots, adoption history, weight changes | Feeds *ranking* only — never the correctness gate |

### The evidence gate

Each category has a minimum evidence bar. A candidate that cannot fill it is discarded before it ever reaches the report:

| Category | Required evidence |
|---|---|
| `correctness` | `call-path` |
| `performance` | `complexity` |
| `security` | `call-path` |
| `maintainability` | `convention-doc` **or** `cross-reference` **or** `complexity` |

### Explainable scoring

Every finding's final score is a transparent product of five factors — no hidden model, no opaque reranker:

```
score = severityWeight × evidenceStrength × fixabilityFactor × historyFactor × weightFactor
```

| Factor | Meaning | Range |
|---|---|---|
| `severityWeight` | category × severity | 0.8 – 12 |
| `evidenceStrength` | strongest evidence kind + chain bonus | 0.5 – 1.5 |
| `fixabilityFactor` | `safe` 1.2 / `review-required` 1.0 / `manual` 0.8 / `none` 0.7 | 0.7 – 1.2 |
| `historyFactor` | Bayesian-smoothed adoption rate | 0.7 – 1.3 |
| `weightFactor` | learned per-rule weight (self-evolution) | 0.5 – 1.5 |

Final selection is a **strict global sort by score** — no per-rule quota reordering, so "sorted by impact" never becomes a lie. Rules that would flood the report limit their own output instead (`maxPerInvocation`), and the report shows the rule distribution so "which rule is spamming?" is a visible fact.

## 4. Built-in rules

| Rule ID | What it finds | ESLint overlap | Auto-fix |
|---|---|---|---|
| `project/convention-violation` | Violations of conventions **the project itself wrote down** (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `.reviewrc`, tsconfig paths) | No — requires reading docs | No (semantic) |
| `structure/layer-violation` | Upper layers importing lower layers directly | No — needs the dependency graph | No (semantic) |
| `refactor/duplicate-code` | Normalised-identical blocks across files | Mostly no | No (semantic) |
| `refactor/dead-export` | Exported but never referenced anywhere in the project | Partly (knip etc.) | No (semantic) |
| `quality/missing-test` | Implementation files with no corresponding test | No | No (semantic) |
| `correctness/missing-error-handling` | Unhandled `await` / promise paths | Partly (needs type-aware lint) | Never auto-inserts `catch` |
| `refactor/long-function` | Excessive length / cyclomatic complexity | Yes (`complexity`) | No |
| `type/any-abuse` | Explicit `any` | Yes (`no-explicit-any`) | No |
| `refactor/magic-number` | Magic numbers **in threshold or semantic positions** | Yes (`no-magic-numbers`) | **Yes** — extracts a named constant |

Two deliberate design constraints worth calling out:

1. **The five exclusive rules have no automatic fixes.** Convention violations, layer violations, duplicate code, dead exports and missing tests all need semantic understanding. Pretending otherwise would produce dangerous diffs, so the tool states plainly that a human or an LLM proposal must close them — and that proposal still has to pass the framework's verification.
2. **Magic numbers are reported only where they matter.** A literal `4000` inside `setTimeout(f, 4000)` is a bug; a literal `0.9` inside a pricing function is a business constant. The rule reports thresholds and semantic positions only, and named constants are never reported at all.

## 5. Rule packs — declarative, signed, distributable

Teams can ship their own conventions as data instead of code (`rulepacks/*.json`):

```json
{
  "name": "team-baseline",
  "version": "1.0.0",
  "languages": ["ts", "tsx", "js", "jsx", "py"],
  "rules": [
    {
      "id": "no-eval",
      "category": "security",
      "severity": "high",
      "impact": "规则包禁止 eval：不可信输入进入 eval 等于交出代码执行权",
      "fixability": "manual",
      "match": { "kind": "forbid-symbol", "symbol": "eval" }
    }
  ]
}
```

| Matcher | Purpose |
|---|---|
| `forbid-symbol` | Ban a symbol / external call |
| `require-naming` | Enforce a naming convention on a target kind |
| `require-import-prefix` | Require imports to use a given prefix |
| `forbid-import-prefix` | Ban imports using a given prefix |
| `max-complexity` / `max-lines` / `max-params` | Threshold constraints |
| `forbid-layer-edge` | Ban a specific upper→lower dependency edge |

Distribution safety is enforced end to end:

- Packages are validated with a strict schema — **an invalid package is rejected whole**, never partially loaded.
- `ed25519` signatures are verified against a **trusted public key that never comes from the audited repository** (`--pubkey` or `CODE_REVIEW_RULEPACK_PUBKEY`).
- **A signed package whose signature does not verify never enters the engine.** A tampered rule must not be able to take effect.
- Signature and verification operate on the **same object**: the raw manifest as written to disk, minus the `signature` field. Schema defaults are never silently folded into the signed bytes.
- `rulepacks verify` exits **1** on unverified or invalid packages — usable as a CI gate.

## 6. MCP server — the engine, exposed to any agent

```json
{
  "mcpServers": {
    "code-review": {
      "command": "node",
      "args": ["/absolute/path/to/code-review-agent/dist/mcp-server.js"]
    }
  }
}
```

| Tool | Purpose | Writes? |
|---|---|---|
| `scan_project` | Scan a project, return a `report_id` plus findings | No — read-only by contract |
| `explain_finding` | Expand one finding: evidence chain, consequence, fixability | No |
| `propose_fix` | Generate a unified diff for a finding | No |
| `apply_fix` | Apply a patch | **Only with explicit `write=true` authorization** |
| `verify_fix` | Re-scan and compare before/after under the same filter basis | No |
| `get_metrics` | Scan history and snapshot trends | No |
| `rule_history` | Adoption / rejection statistics per rule | No |
| `record_decision` | Feed an accept/reject decision back into the Journal | Yes — reports `recorded: false` on failure |

Reports expire after 24 hours; findings are always referenced by id, never inlined into the transcript. `verify_fix` re-scans with the **original scan's severity/rule filters** so before/after are genuinely comparable, and refuses to compare across different project roots.

## 7. Safety model — fail-closed by construction

This is the part that separates an engineering tool from a demo:

| Guarantee | Mechanism |
|---|---|
| **Read-only by default** | Writing requires explicit authorization; scanning writes nothing to the audited repository unless `--journal` is passed |
| **Skipped never means passed** | A verification item that cannot run is recorded as `skipped`, and the patch is **refused** |
| **Verification sees the real change** | The landing flow is **write → command verification → roll back on failure**. Verifying *before* the write would validate the old file — a bug this project hit and fixed |
| **No false "equivalent"** | If a source cannot be parsed (syntax error, unavailable Python interpreter), structural checks return **fail**, not an empty-but-equal surface |
| **No concurrent corruption** | A TOCTOU pre-check refuses to write if the file on disk no longer matches the patch baseline |
| **Untrusted repos cannot steal your keys** | LLM configuration is read **only from user-side environment variables** — never from the audited repository's `.reviewrc`. The key variable name must match a secret-naming allowlist (`_KEY` / `_TOKEN` / `_SECRET`) |
| **Untrusted rules cannot run** | Signed rule packs that fail verification are excluded from the engine, with a loud warning |
| **Untrusted `ruleId` cannot pollute prototypes** | Journal reads and writes touch own properties only; `__proto__` / `constructor` / `prototype` are rejected |
| **Writes report their own failure** | Journal writes return success/failure; failures are surfaced to the caller instead of silently swallowed |

> **Note on AST equivalence:** it is a *structural equivalence proxy*, not a proof of semantic equivalence. It catches "the export changed", "the function was deleted", "the statement count shifted" — it does **not** catch a changed return value. Semantic safety comes from the project's own typecheck and test suite. This distinction is documented, not hidden.

## 8. Quick start

```bash
npm install
npm run build        # tsc + copy Python adapters into dist/
npm test             # 74 tests (unit + MCP end-to-end)

# Scan: findings ranked by impact; read-only unless --journal is passed
node dist/cli.js scan ./repo --format md --severity high --limit 10

# One rule only / ignore the baseline
node dist/cli.js scan ./repo --rule project/convention-violation --no-baseline

# Freeze current findings as the baseline; only new issues are reported afterwards
node dist/cli.js scan ./repo --update-baseline

# Inspect extracted project conventions (debugging the extractor)
node dist/cli.js conventions ./repo

# Auto-fix (dry-run by default; --write lands only after all verifications pass)
node dist/cli.js fix ./repo --rule refactor/magic-number --write

# Adoption / rejection statistics per rule
node dist/cli.js metrics ./repo

# CI advisory: exit code 1 when findings reach the threshold (CI decides whether to block)
node dist/cli.js scan ./repo --fail-on high

# LLM proposals (opt-in, user-side config only)
#   CODE_REVIEW_ALLOW_REMOTE=1 CODE_REVIEW_LLM_ENDPOINT=... CODE_REVIEW_LLM_MODEL=... \
#   CODE_REVIEW_LLM_ENV_KEY=MY_API_KEY
node dist/cli.js propose-llm ./repo --finding <finding-id>

# Self-evolution: shadow-run by default; --apply --yes to commit; --rollback to revert
node dist/cli.js evolve ./repo

# Rule packs: declarative JSON DSL with ed25519 signature verification
node dist/cli.js rulepacks verify ./repo --pubkey team.pub.pem   # exit 1 on unverified / invalid

# Offline evaluation: precision / recall vs labels + linter control group
node dist/cli.js eval ./repo --labels expected.json --format md
```

### Project configuration (`.reviewrc` at the project root)

```json
{
  "verify": {
    "typecheck": "npm run typecheck",
    "test": "npm test"
  },
  "ruleOverrides": {
    "refactor/magic-number": true
  },
  "conventionSeverity": {
    "require-naming": "low"
  }
}
```

### Run it as an MCP server

```bash
node dist/mcp-server.js      # stdio transport
```

## 9. Evaluation — precision you can audit

```bash
node dist/cli.js eval ./repo --labels expected.json --format md
```

The evaluator produces per-rule **precision / recall** plus a **control group** against an existing linter (ESLint for TS/JS; ruff / flake8 / pylint for Python). Overlap is decided by **actual hit location** (same file, same line ±2, matching rule mapping) — not by how the linter config happens to be written, so flipping `error` to `warn` cannot flip the verdict.

| Scenario | Result | Meaning |
|---|---|---|
| Default view (ESLint gets priority) | precision 1.000 / recall 1.000; linter overlap **0.0%**; **7** human-confirmed unique findings | The differentiation is real: nothing we report was already covered by ESLint |
| Forced view (`--force-rule`, ESLint yields) | linter overlap **41.7%**; same **7** unique findings | Quantifies exactly what the "let ESLint go first" policy buys, and proves the unique set is orthogonal to the linter surface |

**Honest scope of these numbers:** they were measured on a **synthetic fixture** shipped with this repository (see [docs/eval-lint-demo.md](docs/eval-lint-demo.md)). Control-group evaluation on **real repositories** and **independent human review** are **Pending** and are tracked as such in the [ROADMAP](docs/ROADMAP.md). No claim is made about production behaviour that this repository cannot reproduce.

## 10. Supported languages

| Language | Front end | Caveat |
|---|---|---|
| **TypeScript / JavaScript** | ts-morph (compiler-grade symbol + type information) | — |
| **Python** | stdlib `ast` in a subprocess (`src/adapters/py_facts.py`) | Reference counting approximates by name occurrence, so **dynamic usage can be under-counted**. `dead-export` is therefore reported conservatively and never auto-fixed |

## 11. Documentation map

| Document | Contents |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | Four-layer architecture, data model, rule interface, scoring formula, noise governance, permission model, MCP toolset |
| [docs/ROADMAP.md](docs/ROADMAP.md) | v0–v3 scope, per-version acceptance criteria, status vocabulary, kill criteria |
| [docs/ADR.md](docs/ADR.md) | 23 decision records, including the alternatives that were rejected and why |
| [docs/eval-lint-demo.md](docs/eval-lint-demo.md) | Control-group evaluation report (synthetic fixture) |
| [docs/整改方案-2026-12-15.md](docs/整改方案-2026-12-15.md) | Remediation plan: transaction-based writes, MCP idempotency, environment sanitisation |
| [docs/裁定记录-源码审计-2026-12-15.md](docs/裁定记录-源码审计-2026-12-15.md) | Adjudication ledger for the external code audit — every item classified with file-level evidence |
| [docs/灵感存档.md](docs/灵感存档.md) | Original design notes (archive) |

## 12. Project status

| Status | Meaning |
|---|---|
| Implemented | The code exists |
| Unit-tested | Covered by the automated suite |
| Evaluated (fixture) | Measured on the synthetic fixture in this repository |
| Evaluated (real repo) | Measured on real repositories |
| Independently verified | Reviewed by an independent person or process |
| Production-ready | Meets the acceptance bar for everyday use |

**Current state:** Implemented + Unit-tested + Evaluated (fixture).
**Pending:** Evaluated (real repo) and Independently verified.

Design and decisions are settled (see [ADR](docs/ADR.md)); **v0–v3 code is complete and running**. Verified to date: compile + **74/74 tests** (re-run 2026-12-15) and **fixture-based** evaluation (precision 1.000; control group on a synthetic fixture — see [docs/eval-lint-demo.md](docs/eval-lint-demo.md)). **Pending**: control-group evaluation on real repositories and independent human review — these are not done and must not be read as passed; see [ROADMAP](docs/ROADMAP.md) for per-capability status and honest gaps.

### Known limitations

Stating these up front is part of the product, not an apology:

- Dynamic dispatch (reflection, registries, runtime-computed names) can hide real usages — the tool **under-reports** rather than guessing.
- A passing test suite is not a proof of business correctness; the tool verifies *structure and contracts*, and leans on your tests for semantics.
- Python analysis is less precise than TypeScript analysis (stdlib `ast`, name-based reference approximation).
- Convention extraction reads natural language; it will miss conventions that are only implied, and it can be noisy in prose-heavy documents.
- Rule packs are validated and signed, but the marketplace itself is out of scope — this repository ships the format and the verification, not a registry.

## 13. Contributing

```bash
npm install
npm run typecheck        # src
npm run typecheck:tests  # tests
npm run build            # tsc + copy Python adapters into dist/
npm test                 # 74 tests (unit + MCP end-to-end)
```

Conventions for contributions:

1. **Evidence first.** A finding without a verifiable evidence chain does not ship.
2. **Uncertainty is discarded, not softened.** If the tool cannot prove it, it does not report it.
3. **Rules never verify themselves.** The framework runs the checks; the rule only declares what it requires.
4. **No aesthetic findings.** Style is ESLint's job.
5. **Public numbers must be traceable.** Every metric in this README points at an artefact in this repository.

## 14. License

**Not yet declared.** This repository is public but carries no license file yet —
the choice between MIT / Apache-2.0 / a proprietary notice is the maintainer\'s call, not the
tool\'s. Until a `LICENSE` file is committed, no grant of rights is made; treat the code as
**all rights reserved**. The publishing checklist (npm strategy, release automation, CI) is

---

*Built as an experiment in making code review an engineering process rather than a conversation.*
