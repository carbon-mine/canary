<img src="assets/branding/canary-tuft.png" width="80" height="80" alt="Yellow canary with a feather tuft">

# canary

canary is Carbon Mine's advisory pull request companion. It watches incoming pull requests across configured Carbon Mine repositories, surfaces sensitive changes early, and gives contributors calm, specific guidance on what needs attention—without blocking merges or replacing human judgment.

## What canary is and where it is going

Small pull requests can carry big commitments: a workflow edit that changes who can publish a release, an auth change that widens access, a migration that alters stored data, or a doc edit that makes a manual process sound automatic. canary exists to catch those moments early with minimal noise:

- **Rules-first and deterministic:** Every finding comes from an explicit, versioned, credential-free repository policy that can be replayed offline.
- **Hybrid 3-layer evaluation:** Deterministic path rules (`src/policy.ts`) stay authoritative, layered with in-memory multi-signal heuristics (`src/heuristics.ts`) and optional bounded semantic escalation (`src/decision-engine.ts` -> Clef 2). See [docs/heuristics.md](docs/heuristics.md).
- **Calm and low-noise:** Routine pull requests stay quiet. When a rule matches, canary posts a single sticky comment and updates it in place as the PR evolves.
- **Helpful to both maintainers and contributors:** Maintainers see sensitive changes (auth, permissions, CI/workflows, releases, data migrations, public contracts, and self-policy) right away; contributors see which paths matched, why they matter, and what to double-check.
- **Advisory, never authoritative:** GitHub branch protections and required CI checks remain the source of truth for merging. canary never bypasses protections or holds a merge button.
- **Bounded semantic layer (optional, experimental):** Alongside deterministic rules, canary explores a bounded, policy-aware decision context pipeline (shadow/experiment stage) that only evaluates approved public context, rejects secrets, supports explicit abstention, and never weakens explicit rules or leaks private data.

## Live status & visuals

When canary posts a pull request comment, it renders under the brand **canary** and updates the same sticky comment in place as revisions arrive. New pull requests (`pull_request.opened`) bypass debounce so canary can claim the first comment slot ahead of slower bots when possible.

Each advisory comment can include:

- A **500×122 Status Card** (`/art/card.svg`) displaying a single unified **Risk (`1–10`)** radial gauge + tier badge (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) and a **PR Readiness** pill (`READY`, `REVIEW`, `NEEDS REVIEW`, `DRAFT · PAUSED`, `INCOMPLETE`, `CHECKING`), with a plain-text fallback (`--plain` in replay or `CANARY_PLAIN_COMMENTS=1` in deployment).
- A matched **500×84 animated ASCII canary perch** (`/art/perch.svg`) served as a theme-aware dark/light SVG synchronized to the unified risk tier.
- Concrete, diff-grounded **Review advice** (`What changed`, `Why it matters`, `What to check`) plus per-file `+add/-del` tables, file summaries, and a collapsible `Other changed files` list.

| Signal | Value | Meaning | Next action |
| --- | --- | --- | --- |
| Risk | `1–2/10` (`LOW`) | Routine docs, tests, or small unflagged change with no rule or heuristic triggers. | Proceed with standard review (`READY`). |
| Risk | `3/10` (`LOW`) | Small, low-churn edit touching a sensitive path with no dangerous diff heuristics. | Quick skim of the matched path (`REVIEW`). |
| Risk | `4–6/10` (`MEDIUM`) | Moderate-to-substantial change across sensitive paths, dependency batch, or cross-layer refactor. | Focused maintainer review of listed files and checks (`REVIEW`). |
| Risk | `7–8/10` (`HIGH`) | High-severity diff-content signal or very large cross-layer sensitive PR. | Thorough maintainer/security review before merge (`NEEDS REVIEW`). |
| Risk | `9–10/10` (`CRITICAL`) | Critical security or CI privilege-escalation signal (`pull_request_target`, command/SQL injection). | Careful security review before merge (`NEEDS REVIEW`). |
| Readiness | `READY` | Full file inventory checked; no rules or heuristics flagged. | Continue standard GitHub checks and review. |
| Readiness | `REVIEW` / `NEEDS REVIEW` | Policy rules, diff heuristics, or semantic escalation flagged items to check. | Verify the listed checks and changed files on the PR. |
| Readiness | `DRAFT · PAUSED` | Pull request is a draft; file reads are skipped. | Mark ready for review to trigger full evaluation. |
| Readiness | `INCOMPLETE` | GitHub returned a truncated or partial file inventory. | Inspect remaining changed paths manually before merging. |
| Readiness | `CHECKING` | Assessment is queued or in progress for the latest revision. | Wait briefly for the sticky comment to update. |

## Current status

- **Hosted Worker:** `carbon-mine-canary` on Cloudflare Workers with SQLite Durable Objects.
- **Staging Worker:** `carbon-mine-canary-staging` for isolated verification before production deploys.
- **Pilot:** [Installable GitHub App](https://github.com/apps/carbon-canary) running a rules-only pilot on `carbon-mine/canary` (see [PR #5](https://github.com/carbon-mine/canary/pull/5)).
- **Panel rollout:** Scoped advisory rollout on `carbon-mine/carbonpanel` using a separate Panel-scoped publisher registration, while keeping other repositories read-only/shadow or disabled.

## How it works

1. **Receive & verify:** GitHub webhooks and a 30-minute reconciliation cron hit the Worker, where HMAC signatures, delivery IDs, and immutable repository/installation scopes are verified fail-closed.
2. **Queue & debounce:** Each enrolled repository runs in its own SQLite-backed Durable Object (`RepositoryReview`), with immediate scheduling on `opened` events and a 4-second debounce on subsequent updates.
3. **Evaluate rules:** `assessPull` reads the PR revision and changed-file inventory from GitHub, discarding stale revisions and evaluating deterministic rules in `src/policy.ts`.
4. **Render sticky comment:** `src/comment.ts` (with SVG artwork from `src/art.ts`) produces one escaped, low-noise sticky comment—or stays quiet when no rule matches.

See the [architecture guide](docs/architecture.md) for the full diagram and design invariants.

## Quickstart

Requires Node.js 22 or later. Replay works completely offline with synthetic fixtures.

```sh
npm ci
npm run verify
npm run replay -- test/fixtures/flagged.json
npm run replay -- test/fixtures/flagged.json --format markdown
npm run replay -- test/fixtures/flagged.json --format markdown --plain
npm run replay -- test/fixtures/quiet.json
npm run policy:check -- test/fixtures/repository-policies.json
```

## Documentation

- [Architecture](docs/architecture.md) — system diagram, modules, and design invariants.
- [Multi-signal heuristics](docs/heuristics.md) — 3-layer evaluation, 13-detector catalog, risk tiers, dampening rules, and replay fixtures.
- [Architecture decisions (ADRs)](docs/adr/README.md) — rationale for hosting and platform choices.
- [Policy promotion](docs/policy-promotion.md) — activation records, self-policy protection, policy-only rollback, and onboarding defaults.
- [Operator guide](docs/operations.md) — deployment, SVG endpoints, App naming, health checks, rollback runbook, and onboarding repositories.
- [Contributing](CONTRIBUTING.md) — local checks, rule authoring, sensitivity levels, and PR workflow.
- [Agent guide](AGENTS.md) — concise stack, module map, commands, and safety rules for coding agents.
- [Security policy](SECURITY.md) — private vulnerability reporting.
- [Branding](assets/branding/README.md) — **tuft** icon assets and reproduction steps.
- [Experiments](experiments/README.md) — Clef 2 shadow replay and bounded public context pipeline.
