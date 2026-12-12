# code-review-agent

> Turn code review from "a human reads the code and finds problems" into "the machine finds problems structurally and proposes machine-verifiable fixes".
>
> **English** | [中文](README.zh-CN.md)

## The three problems it solves

1. **Opinions without evidence** — "this should be refactored" gives the reader no way to judge whether to act.
2. **Opinions without fixes** — leaving the actual work to the user helps nobody.
3. **Noise** — once a tool starts reporting "use const here" and "add a comment", users disable it on the second run.

## Positioning

**Cross-file semantics and project conventions first; style issues are left to ESLint.**

The division of labour is not "who reports", it is **"who owns the fix"**:

| | ESLint | This tool |
|---|---|---|
| Whether to report | Decided by project config; rule types it already covers are not re-reported here | Exclusive: project conventions, cross-layer calls, duplicate code, dead exports, missing tests |
| How to fix | Not provided | A diff per finding, or an explicit statement of why it cannot be fixed automatically |
| Evidence shape | Rule hit | Evidence chain + explainable ranking + historical adoption rate |

- **We do**: findings that need cross-file/cross-layer reasoning, reading the project's own conventions, and producing verifiable fixes.
- **We do not**: style linting, dependency CVEs, SAST scanning, or aesthetic suggestions.
- **Relationship with ESLint**: its config and results are consumed as a *fact source*, not reimplemented.

## Shape

**MCP as the engine, Skill as the interaction, Expert as the persona.**

There is exactly one implementation of the rules and detection logic (the MCP server); how to talk to users lives in the Skill; judgment, follow-up questions and explanation live in the Expert.

## What makes it different

1. Every finding carries an **evidence chain**: `file:line` + a concrete consequence + a verifiable fix, not just an opinion.
2. Every finding carries **"how many times this suggestion was accepted historically"**, so the tool keeps getting more accurate with use.

## Quick start (CLI)

```bash
# Scan: findings ranked by impact (Markdown or JSON)
code-review scan ./repo --format md --severity high --limit 10

# One rule only / ignore the baseline
code-review scan ./repo --rule project/convention-violation --no-baseline

# Freeze current findings as the baseline; only new issues are reported afterwards
code-review scan ./repo --update-baseline

# Inspect extracted project conventions (debugging the extractor)
code-review conventions ./repo

# Auto-fix (dry-run by default; --write lands only after all verifications pass)
code-review fix ./repo --rule refactor/magic-number --write

# Adoption/rejection statistics per rule
code-review metrics ./repo

# CI advisory: exit code 1 when findings reach the threshold (CI decides whether to block)
code-review scan ./repo --fail-on high

# LLM proposals (opt-in): requires llm.allowRemote=true in .reviewrc;
# a proposal must pass api-diff + typecheck + test before --write
code-review propose-llm ./repo --finding <finding-id>

# Self-evolution: shadow-run by default; --apply --yes to commit; --rollback to revert
code-review evolve ./repo

# Rule packs: declarative JSON DSL; ed25519 signature verification
code-review rulepacks ./repo --pubkey team.pub.pem

# Offline evaluation: precision/recall vs labels + linter control group
code-review eval ./repo --labels expected.json --format md
```

Rewrite-verification commands live in `.reviewrc` at the project root:

```json
{
  "verify": {
    "typecheck": "npm run typecheck",
    "test": "npm test"
  }
}
```

When `typecheck` is not configured, that verification item is recorded as `skipped`, and **skipped does not mean passed** — the patch is refused.

## As an MCP server for any agent

```bash
npm run mcp        # or after build: node dist/mcp-server.js
```

```json
{
  "mcpServers": {
    "code-review": {
      "command": "npx",
      "args": ["tsx", "src/mcp-server.ts"]
    }
  }
}
```

Eight tools: `scan_project` / `explain_finding` / `propose_fix` / `apply_fix` (explicit write authorization required) / `verify_fix` / `get_metrics` / `rule_history` / `record_decision`. Reports expire after 24 hours; findings are referenced by id.

## Supported languages

- **TypeScript / JavaScript** (ts-morph)
- **Python** (stdlib `ast`, facts produced by `src/adapters/py_facts.py`)

## Evaluation (control group & precision)

```bash
code-review eval ./repo --labels expected.json --format md
```

Outputs per-rule precision / recall plus a control group against an existing linter (ESLint for TS/JS, ruff/flake8/pylint for Python): the share of our findings that the linter could also have found, matched by actual hit location. The acceptance bar is < 20% overlap plus human-confirmed findings unique to this tool.

## Safety model (why you can trust a patch)

- Default is **read-only**. Writing requires explicit authorization.
- The landing flow is **write → verify → roll back on failure** (structural checks run before the write; `typecheck`/`test` run on the patched code), plus a TOCTOU pre-check.
- **Skipped never counts as passed.** An unverified patch is refused.
- Rule packages with a signature that does not verify never enter the engine.

## Development

```bash
npm install
npm run typecheck        # src
npm run typecheck:tests  # tests
npm run build            # tsc + copy Python adapters into dist
npm test                 # 36 tests (unit + MCP end-to-end)
```

## Documentation

All design docs are currently written in Chinese:

| Doc | Content |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | Four-layer architecture, data model, rule interface, ranking formula, noise governance, permission model, MCP toolset |
| [docs/ROADMAP.md](docs/ROADMAP.md) | v0–v3 scope, per-version acceptance criteria, kill criteria |
| [docs/ADR.md](docs/ADR.md) | Decision records, including rejected alternatives and why |
| [docs/灵感存档.md](docs/灵感存档.md) | Original design notes (archive) |

## Status

Design and decisions are settled (see [ADR](docs/ADR.md)); **v0–v3 code is complete and running**, with the full verification suite green (compile, 36 tests, precision and control-group evaluation). See [ROADMAP](docs/ROADMAP.md) for the implementation status and remaining honest gaps.
