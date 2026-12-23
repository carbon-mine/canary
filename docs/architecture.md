# Architecture

canary is a rules-first Cloudflare Worker backed by one SQLite Durable Object per enrolled repository. Network adapters, webhook verification, and persistent queue state are separated from pure evaluation and rendering logic so pull request behavior can be replayed offline.

## Data flow

```mermaid
flowchart TD
    GH["GitHub Webhooks"] --> WK["Cloudflare Worker (/github/webhook, /health, /art/canary/:state.svg, /art/status.svg)"]
    CRON["30-min Reconciliation Cron"] --> WK
    WK --> GATE["Signature & Scope Gate (src/webhook.ts, src/scope.ts)"]
    GATE --> DO["Durable Object: RepositoryReview (SQLite jobs, deliveries, access)"]
    DO --> API["GitHub API Adapter: assessPull (src/github.ts)"]
    API --> POL["Policy Evaluator (src/policy.ts)"]
    API -.-> HEU["Multi-Signal Heuristics (src/heuristics.ts)"]
    POL --> REN["Comment Renderer (src/comment.ts + src/art.ts)"]
    REN --> COMMENT["Sticky PR Comment on GitHub"]
    HEU -.-> ENG["Decision Engine & Escalation Gate (src/decision-engine.ts)"]
    ENG -.-> CTX["Optional Bounded Decision Context (src/context.ts)"]
    CTX -.-> CLEF["Clef Request/Result Validation (src/clef-replay.ts)"]
    CLEF -.-> EXP["Local Shadow Experiment (experiments/clef-worker.ts)"]
```

Evaluation follows a hybrid 3-layer model—deterministic path policy (`src/policy.ts`) -> in-memory multi-signal heuristics (`src/heuristics.ts`) -> bounded decision-model escalation (`src/decision-engine.ts` -> Clef 2)—where Layer 1 rules remain authoritative and cannot be cleared by later layers. See [heuristics.md](heuristics.md) for the detector catalog, dampening rules, and risk tiers.

The dashed path is strictly separated from the hosted webhook Worker and has no live inference binding in production. See [experiments/README.md](../experiments/README.md) for details.

## Component overview

- **Worker entrypoint (`src/worker.ts`):** Handles `GET /health`, `POST /github/webhook`, SVG artwork endpoints (`/art/canary/:state.svg`, `/art/status.svg`), and the scheduled 30-minute reconciliation trigger. Enforces a 1 MB webhook body cap and requires a configured `WEBHOOK_SECRET`.
- **Signature & scope gate (`src/webhook.ts`, `src/scope.ts`):** Verifies HMAC-SHA256 webhook signatures, validates delivery IDs, and routes events only to explicitly configured, valid scopes. Invalid `REPOSITORY_POLICIES` entries fail closed.
- **Per-repository queue (`src/repository.ts`):** Each repository uses its own SQLite-backed `RepositoryReview` Durable Object storing `repository_access`, `access_deliveries`, `deliveries`, and `jobs`. No diffs or access tokens are persisted.
- **GitHub adapter (`src/github.ts`):** Mints short-lived repository-scoped installation tokens, fetches PR metadata and paginated changed-file inventories, checks comment ownership, and publishes sticky comments with `POST`/`PATCH`.
- **Policy evaluator (`src/policy.ts`):** Evaluates case-sensitive glob patterns (including renames and deletions), infers sensitivity (`critical`, `high`, `medium`, `low`, `none`), and derives readiness (`ready`, `needs-review`, `draft`, `incomplete`, `pending`).
- **Renderer (`src/comment.ts`, `src/art.ts`):** Escapes untrusted paths and renders one sticky Markdown comment with either theme-aware animated SVG art or plain-text ASCII art.

## Key design invariants

1. **Fail-closed scope validation:** `parseRepositoryPolicies` rejects non-Carbon Mine repositories, reserved IDs/names, invalid commit SHAs, unsupported modes, oversized payloads (> 5 KB), and unsafe relative paths. An invalid registry leaves additional repositories inactive without breaking existing `canary` self-pilot state.
2. **Immutable repository IDs:** Webhook routing checks exact `installation.id`, exact immutable `repository.id`, and lowercase `repository.full_name` before scheduling work. Access events (`installation`, `installation_repositories`) affect only matching scopes.
3. **First-comment debounce policy:** `pull_request.opened` events bypass debounce (`0ms`) to claim the first comment slot ahead of slower bots when possible; subsequent updates debounce for `4s` (`DEBOUNCE_MS = 4000`) to coalesce rapid pushes.
4. **Stale-revision discarding:** Jobs carry a monotonic `generation`. `assessPull` compares `head.sha`, `base.sha`, `base.ref`, `state`, and `draft` both before publishing and immediately after publishing, discarding stale work and retrying cleanly when a PR changes mid-flight.
5. **Tombstone comment IDs:** Once canary stores a `comment` ID for a PR, a `404` or non-matching comment preserves that ID as a tombstone (`null` lookup result) instead of posting replacement spam after a maintainer deletes the comment.
6. **App-ID comment ownership across renames:** Sticky comment lookup matches `performed_via_github_app.id` when available, with `slug[bot]` as fallback, plus the hidden HTML marker and exact `issue_url`. This preserves comment identity even if a GitHub App slug is renamed.
7. **Zero-mutation shadow mode:** Repositories in `shadow` mode request read-only installation tokens scoped to a single repository and emit structured assessment logs only. They never create, edit, or delete GitHub comments.
8. **Secret-gated public-only inference context:** The optional context builder (`src/context.ts`) requires public visibility, explicit opt-in, secret detection screening, deterministic hunk IDs, trusted base-revision references, and token budgets. Findings from an experimental model never weaken deterministic rules.

## Related docs

- [README.md](../README.md) — product overview and visuals table.
- [heuristics.md](heuristics.md) — 3-layer evaluation, 13-detector catalog, dampening rules, risk tiers, and replay fixtures.
- [operations.md](operations.md) — deployment, SVG configuration, rollback, and onboarding.
- [AGENTS.md](../AGENTS.md) — concise module map and repo conventions.
- [experiments/README.md](../experiments/README.md) — Clef 2 shadow replay and bounded context pipeline.
