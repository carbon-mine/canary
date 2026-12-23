# Multi-signal heuristics & 3-layer evaluation

canary evaluates pull requests with a hybrid 3-layer engine designed to catch risky changes that path globbing alone misses—while keeping deterministic path rules authoritative, low-noise, and offline-replayable.

## Overview & motivation

Path-only policy matching (`src/policy.ts`) excels when a repository already isolates sensitive surfaces into well-known directories (for example `.github/workflows/**` or `auth/**`). In practice, real pull requests also introduce risk in unexpected places:

- A workflow edit inside `.github/workflows/**` may look routine by path alone while actually escalating privileges with `pull_request_target`, `write-all`, or shell expression interpolation.
- An unruled application file (such as `app/search.ts`) may add raw SQL interpolation or shell execution with no policy path match.
- A large test-only or comment-only edit inside a tracked directory can create unnecessary alert fatigue if treated identically to executable logic changes.
- A cross-layer refactor spanning business logic and database queries with no test delta may carry subtle regressions without triggering any single keyword detector.

Layer 1 deterministic rules remain the source of truth: no heuristic dampening rule or experimental model decision can ever clear, suppress, or downgrade an explicit path rule finding.

## Design inspirations

canary's heuristic layer adapts proven practices from established static analysis, defect prediction, and PR review systems:

- **Google Tricorder:** Prioritize low false-positive rates, actionable findings tied to concrete evidence, and strict noise dampening for comment-only edits.
- **Just-In-Time (JIT) defect prediction:** Track structural change signals—subsystem diffusion, churn, file count, and missing test deltas—instead of relying solely on line count or filenames.
- **CodeRabbit:** Organize security blast radius into clear risk tiers (`none`, `low`, `medium`, `high`, `critical`) that summarize why a change deserves attention.
- **Qodo:** Constrain semantic review to tightly bounded, relevant context rather than sending unbounded diffs to a model.
- **GitHub Actions workflow security patterns:** Detect well-known CI/CD privilege-escalation primitives (`pull_request_target`, broad `GITHUB_TOKEN` permissions, unpinned action tags, untrusted context interpolation in `run:`, and secret exposure).

## 3-layer architecture

```mermaid
flowchart LR
    DIFF["PR Metadata & In-Memory Patches"] --> L1["Layer 1: Path Policy (src/policy.ts)"]
    DIFF --> L2["Layer 2: Heuristics Engine (src/heuristics.ts)"]
    L1 --> MERGE["Escalation Gate & Signal Aggregation"]
    L2 --> MERGE
    MERGE -->|"shouldEscalateToModel = true (public + opt-in)"| L3["Layer 3: Decision Engine (src/decision-engine.ts -> Clef 2)"]
    MERGE --> UI["Unified Sticky Comment (src/comment.ts + src/art.ts)"]
    L3 -->|"Hunk-ID verified advisory signal"| UI
```

- **Layer 1 (`src/policy.ts`):** Deterministic, case-sensitive path rules, sensitivity ranking, readiness derivation, and `selfPolicy` protection. Always authoritative.
- **Layer 2 (`src/heuristics.ts`):** Pure, in-memory diff inspection that runs 13 targeted detectors, computes blast-radius metrics, applies noise dampening, and scores risk on a `0-100` scale.
- **Layer 3 (`src/decision-engine.ts` -> Clef 2):** Optional, bounded semantic escalation gated by `shouldEscalateToModel`, public visibility, opt-in configuration, secret screening, token budgets, and hunk-ID verification. Never enabled implicitly on private or non-opted-in repositories.
- **Unified comment UI (`src/comment.ts` + `src/art.ts`):** Renders one escaped sticky PR comment combining Layer 1 findings, Layer 2 risk signals, and (when eligible and verified) Layer 3 advisory context.

## Detector catalog

All 13 detectors operate on added or modified diff content in memory and emit structured signal metadata without retaining raw source snippets.

| Detector ID | Category | Severity | Weight | What it flags | False-positive guardrails |
| --- | --- | --- | --- | --- | --- |
| `workflow-pull-request-target` | `ci-release` | `critical` | 55 | Triggers on `pull_request_target` in `.github/workflows/**`. | Scoped to workflow YAML files and non-comment lines; ignores prose mentions in docs. |
| `workflow-write-all` | `ci-release` | `high` | 32 | Broad `permissions: write-all` grants in workflow files. | Matches YAML permission keys inside workflow files only; skips commented examples. |
| `workflow-unpinned-action` | `ci-release` | `medium` | 16 | `uses:` references pinned to mutable tags or branches (e.g., `@v4`, `@main`) rather than a 40-char commit SHA. | Excludes local relative actions (`./...`), Docker digests, and full 40-hex SHA pins. |
| `workflow-expression-injection` | `ci-release` | `high` | 35 | Untrusted `${{ github.event.* }}` or PR title/body/ref expressions interpolated directly inside `run:` blocks. | Scoped to `run:` steps in workflow YAML; ignores safe `env:` indirection when expressions are not interpolated in shell commands. |
| `workflow-secret-exposure` | `ci-release` | `high` | 30 | Printing, echoing, writing to logs/artifacts, or passing broad `secrets` objects insecurely in workflow steps. | Ignores standard `env:` injection into trusted action inputs when not echoed or serialized; never logs secret values. |
| `auth-crypto-weakness` | `auth-crypto` | `high` | 28 | Weak hashes/ciphers (e.g., `md5`, `sha1`, `rc4`), insecure randomness for tokens, or disabled TLS verification. | Skips comment-only lines and obvious test fixtures unless production auth paths are modified. |
| `auth-boundary-bypass` | `auth-crypto` | `high` | 30 | Weakened auth/RBAC checks, fail-open permission guards, wildcard CORS with credentials, or skipped signature verification. | Requires executable diff additions in non-doc files; ignores purely explanatory comments. |
| `command-injection` | `injection` | `critical` | 50 | Dynamic shell execution with interpolated inputs (`exec`, `execSync`, `shell: true` with variable strings). | Ignores static literal commands and parameterized `execFile` / argv-array calls. |
| `sql-injection` | `injection` | `critical` | 50 | String concatenation or template interpolation inside SQL query calls (`db.query`, `execute`, raw `SELECT`/`UPDATE`/`DELETE`). | Allows parameterized queries (`$1`, `?`, bound arrays) and skips comment/doc-only changes. |
| `destructive-db-ddl` | `database` | `high` | 30 | Destructive schema operations (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, irreversible table resets). | Scoped to SQL/migration/data-access files; ignores comments and rollback documentation unless executable. |
| `ssrf-path-traversal` | `egress-path` | `high` | 26 | Unvalidated user-controlled URLs passed to outbound HTTP clients or path joins without traversal checks. | Avoids flagging hardcoded URLs/static asset paths; checks for variable interpolation in fetch/path sinks. |
| `supply-chain-hook` | `supply-chain` | `high` | 28 | Added/modified package lifecycle scripts (`preinstall`, `postinstall`, `prepare`), registry overrides, or piped remote installers (`curl ... \| sh`). | Scoped to manifests, lockfile-adjacent configs, and shell/CI scripts; ignores plain prose docs. |
| `docs-security-guarantee` | `docs-guarantee` | `low` | 12 | Documentation edits introducing strong security, privacy, compliance, or automatic-guarantee claims. | Scoped to documentation files; never triggers `critical` on wording alone and stays advisory. |

> [!NOTE]
> For non-dampened changes, detector weights are summed with a blast-radius bonus and clamped to `0-100`. Any `critical` signal floors the score at `80`; any `high` signal floors it at `60`. Layer 1 deterministic rules always remain authoritative.

## Blast-radius metrics

Alongside detector matches, Layer 2 computes lightweight structural metrics modeled on JIT defect prediction:

- **Files changed & churn:** Total modified files, added lines, and deleted lines.
- **Subsystem diffusion:** Count of distinct top-level directories/subsystems touched (e.g., `app/`, `db/`, `.github/`). Cross-layer edits raise structural risk even without a high-severity keyword match.
- **Test delta:** Whether accompanying test files were added or updated relative to production code changes. Missing test coverage on multi-subsystem logic changes raises review priority.
- **Executable vs. non-executable ratio:** Distinguishes comment-only, docs-only, and test-only diffs from production logic edits.

## Noise dampening rules

To preserve contributor trust and avoid noisy false positives on routine edits, Layer 2 applies explicit dampening tags when no critical/high security override is present:

- **`comments_only_dampened`:** Triggered when every changed line in executable files is a comment or whitespace addition/removal. Clears Layer 2 heuristic signals and sets heuristic `riskScore` to `0` (`none`).
- **`docs_only_dampened`:** Triggered when the PR modifies only documentation files without triggering `docs-security-guarantee`. Clears Layer 2 heuristic signals and sets heuristic `riskScore` to `0` (`none`).
- **`tests_only_dampened`:** Triggered when the PR changes only test files with no production code modifications. Scales non-critical signal weights and the blast-radius bonus by `0.3` while keeping `critical` signals at full weight.

Dampening applies strictly to Layer 2 heuristic scoring. Explicit Layer 1 deterministic policy rules in `src/policy.ts` can never be dampened away.

## Risk-score tiers

Heuristic scoring clamps total risk to `0-100` and maps it to the same sensitivity vocabulary used across canary:

| Score range | Risk tier | Meaning | Typical action |
| --- | --- | --- | --- |
| `0-14` | `none` | No meaningful heuristic risk (or safely dampened routine edit). | Stay quiet unless Layer 1 rules matched or an existing sticky comment must update. |
| `15-34` | `low` | Minor risk signal or small isolated change. | Surface briefly during routine review; do not escalate by default. |
| `35-59` | `medium` | Moderate risk, unpinned workflow action, doc security guarantee, or ambiguous cross-layer refactor. | Highlight in advisory comment and consider Layer 3 escalation when eligible. |
| `60-79` | `high` | High-risk security, data-safety, supply-chain, or boundary finding. | Request focused owner review of matched files and hunks before merge. |
| `80-100` | `critical` | Multiple high-impact signals or critical escalation (e.g., `pull_request_target` + expression injection). | Prominent advisory warning recommending security/owner review before merge. |

## Escalation gating (`shouldEscalateToModel`)

Layer 3 (`src/decision-engine.ts` -> Clef 2) is intentionally conservative and runs only when `shouldEscalateToModel` returns `true` **and** all privacy/opt-in gates pass:

1. **Public + opt-in required:** Downstream Layer 3 execution requires a verified public repository and explicit opt-in configuration.
2. **Not clearly dampened:** Changes flagged with `comments_only_dampened` or `docs_only_dampened` (when no `docs-security-guarantee` signal fired) never record escalation reasons.
3. **Escalation reasons:** `shouldEscalateToModel` is `true` when at least one of the following holds:
   - `ambiguous_risk_band` — heuristic `riskScore` falls in `20-64`.
   - `unruled_code_risk` — an unruled non-doc, non-test file changed and `riskScore >= 15`.
   - `cross_layer_missing_tests` — two or more non-test, non-doc layers changed with `testDelta === "missing"`.
   - `docs_security_guarantee` — documentation introduced a security/guarantee claim.
4. **Budget and secret gates pass:** `src/context.ts` completes secret screening and token budgeting without tripping fail-closed checks.

When escalation is skipped, rejected, abstains (`unknown`), or times out, canary falls back cleanly to Layer 1 + Layer 2 results.

## Privacy & safety invariants

- **Patches stay strictly in-memory:** Unified diff patches are inspected only inside the active assessment invocation and are never persisted to Durable Object SQLite storage or written to logs.
- **No raw secrets or snippet text in logs/signals:** Structured detector signals emit detector IDs, categories, severities, weights, counts, and hunk IDs—never raw secret values, credentials, or source code snippets.
- **Public-only opt-in model gating:** Private, internal, or unknown-visibility repositories never send context to any model. Semantic escalation requires explicit opt-in.
- **Hunk-ID evidence binding:** Bounded context attaches deterministic hunk IDs to every included diff hunk. Model responses referencing unknown or fabricated hunk IDs are rejected before rendering.
- **Anti-false-clearance guarantee:** Neither Layer 2 dampening nor Layer 3 model output can clear, suppress, hide, or downgrade an explicit Layer 1 path policy finding. Unverified or incomplete inventories remain visibly `INCOMPLETE`.

## Replay fixtures

Five synthetic fixtures under `test/fixtures/heuristics/` exercise common heuristic scenarios completely offline (using fake SHAs and the synthetic `example/canary` repository):

| Fixture | Scenario | Expected heuristic focus |
| --- | --- | --- |
| [comment-only.json](../test/fixtures/heuristics/comment-only.json) | Comment-only additions in `src/widget.ts` | Triggers `comments_only_dampened`; stays quiet / `none`. |
| [test-only.json](../test/fixtures/heuristics/test-only.json) | Large test-only file addition (`test/widget.test.mjs`) with harmless assertions | Triggers `tests_only_dampened`; avoids churn false positives. |
| [workflow-escalation.json](../test/fixtures/heuristics/workflow-escalation.json) | `.github/workflows/pr.yml` adding `pull_request_target`, `permissions: write-all`, unpinned `actions/checkout@v4`, and `${{ github.event.pull_request.title }}` inside `run:` | Fires multiple workflow detectors and lands in `critical` risk. |
| [sql-injection-unruled.json](../test/fixtures/heuristics/sql-injection-unruled.json) | Unruled `app/search.ts` adding interpolated `db.query(\`SELECT * FROM items WHERE name = '${term}'\`)` | Catches `sql-injection` even without a matching Layer 1 path rule. |
| [ambiguous-refactor.json](../test/fixtures/heuristics/ambiguous-refactor.json) | Cross-layer refactor in `app/billing.ts` and `db/queries.ts` with no test delta | Exercises blast-radius diffusion and missing-test-delta escalation (`shouldEscalateToModel`). |

## Related docs

- [Architecture](architecture.md) — system diagram, modules, and design invariants.
- [README.md](../README.md) — product overview, visuals table, and quickstart.
- [Experiments](../experiments/README.md) — Clef 2 shadow replay and bounded public context pipeline.
- [Agent guide](../AGENTS.md) — module map, commands, and branding/safety rules.
