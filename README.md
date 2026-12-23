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

- An **animated colored ASCII canary** served by the Worker as a theme-aware dark/light SVG (`/art/canary/<state>.svg`), with a plain-text fallback (`--plain` in replay or `CANARY_PLAIN_COMMENTS=1` in deployment).
- A visual **Sensitivity Level** meter (`NONE`, `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) derived from the highest matched rule severity.
- A visual **PR Readiness** badge (`READY`, `NEEDS REVIEW`, `DRAFT · PAUSED`, `INCOMPLETE`, `CHECKING`) reflecting the current evaluation state.

| Signal | Value | Meaning | Next action |
| --- | --- | --- | --- |
| Sensitivity | `NONE` | No configured sensitive rule matched. | Keep quiet; proceed with normal review. |
| Sensitivity | `LOW` | Minor policy-tracked change. | Skim affected paths during routine review. |
| Sensitivity | `MEDIUM` | Documentation, copy, UI, or communication surface changed. | Confirm documented claims and comment behavior match reality. |
| Sensitivity | `HIGH` | CI/workflows, release config, policy, state, or data contract changed. | Owner or area maintainer reviews the linked files before merge. |
| Sensitivity | `CRITICAL` | Auth, permissions, access control, security, or data-egress boundary changed. | Careful security/owner review before merge. |
| Readiness | `READY` | Full file inventory checked; no sensitive rules matched. | Continue standard GitHub checks and review. |
| Readiness | `NEEDS REVIEW` | One or more policy rules matched on this revision. | Answer the listed review questions or confirm scope on the PR. |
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
