# ADR 0001: Hosting canary on Cloudflare Workers + SQLite Durable Objects vs. GitHub Actions

- **Status:** Accepted
- **Date:** 2026-12-23
- **Tracking:** CAN-29

## Context

canary is Carbon Mine's advisory pull request companion. Its runtime needs to:

1. Receive signed GitHub webhooks (`pull_request`, `push`, `installation`, `installation_repositories`) and verify HMAC signatures before accepting work.
2. Respond quickly on `pull_request.opened` so the sticky advisory comment can claim the first comment slot ahead of slower bots when possible.
3. Coalesce bursts of updates (`synchronize`, `edited`) per repository, track delivery IDs and sticky comment IDs (including tombstones), and pause/resume cleanly on installation access changes.
4. Recover missed events via scheduled reconciliation and retry transient GitHub API errors with bounded backoff.
5. Serve theme-aware animated ASCII SVG assets (`/art/canary/<state>.svg`, `/art/status.svg`) referenced inside sticky comments.
6. Keep runtime GitHub App credentials strictly isolated from untrusted pull request CI jobs.

We evaluated two hosting options: **Cloudflare Workers + SQLite Durable Objects** (selected) and a **GitHub Actions webhook/cron runner**.

## Decision

Host canary on **Cloudflare Workers** (`carbon-mine-canary` and `carbon-mine-canary-staging`) backed by one SQLite Durable Object (`RepositoryReview`) per enrolled repository, with a 30-minute Cron Trigger (`*/30 * * * *`) for reconciliation.

Keep **GitHub Actions** strictly for CI verification, building release-candidate bundles, and offline simulation tests—never as the live webhook runtime.

## Comparison

Measurements marked **observed** come from canary's own Wrangler deploys and pilot logs; numbers marked **estimated** are directional industry/platform ranges used for planning rather than benchmarks measured in this repository.

| Criterion | Cloudflare Workers + SQLite DO (Selected) | GitHub Actions Runner |
| --- | --- | --- |
| **Cold start / latency** | **Observed:** `2 ms` Worker startup; `~1 s` end-to-end immediate response on `pull_request.opened` (`0 ms` debounce). | **Estimated:** `15–45 s` typical runner startup/queueing latency, making first-comment placement unreliable. |
| **Bundle / deploy speed** | **Observed:** `62.87 KiB` bundle (`16.83 KiB` gzip); `~2–4 s` deploy via Wrangler. | **Estimated:** No separate bundle deploy step, but every event pays full job boot and checkout/setup time. |
| **Durable per-repository state & coalescing** | Transactional SQLite DO per `installationId:repositoryId` (legacy `repositoryId` key preserved for `carbon-mine/canary`). Provides exact `4 s` debounce, atomic `access_deliveries` and `deliveries` deduplication, monotonic `generation` / `accessEpoch` guards, and persistent comment tombstones without external infrastructure. | Stateless runners. Reliable coalescing, delivery deduplication, and comment-ID tombstones would require an external database or brittle cache/artifact workarounds with race conditions. |
| **Missed-event recovery & retries** | Built-in `*/30 * * * *` Cron Trigger plus DO `setAlarm` for exact-time exponential backoff and `Retry-After` handling. | Cron schedules experience platform jitter (often minutes late under load) and have no exact-time per-PR retry alarm primitive. |
| **Animated SVG hosting** | Native `/art/canary/<state>.svg` and `/art/status.svg` routes served at the edge from the same Worker with zero extra deployment surface. | Requires a separate static/edge host (e.g., Pages, CDN, or object storage) to serve dynamic state/theme SVGs embedded in PR comments. |
| **Security & credential isolation** | Runtime secrets (`APP_KEY`, `WEBHOOK_SECRET`, optional `PANEL_ADVISORY`) live in the Worker secret store, completely isolated from PR CI runners. Zero deployment credentials sit in PR jobs, and default scope is read-only (`shadow`). | Requires care to avoid exposing webhook/App credentials near workflows triggered by pull requests; a separate relay service is still needed to receive GitHub App webhooks securely. |
| **Cost & idle overhead** | **Estimated:** Free or minimal idle cost at 1–3 repositories (pay-per-request with zero always-on VMs). | **Estimated:** Free tier minutes work for low volume on public repos, though repeated cron/webhook invocations consume private-repo minutes quickly and pay runner boot overhead on every event. |

## Tradeoffs & Risks

- **Cloudflare platform coupling:** Durable Object SQLite storage and `setAlarm` are Cloudflare-specific. We mitigate this by keeping evaluation, scope parsing, context building, and comment rendering pure and offline-testable in `src/policy.ts`, `src/scope.ts`, `src/context.ts`, `src/comment.ts`, and `src/art.ts`.
- **Stateful rollback nuance:** Redeploying an older Worker bundle rolls back code only—not SQLite tables or rows inside `RepositoryReview`. Schema compatibility must be enforced explicitly (see [operations.md](../operations.md#rollback--forward-repair-runbook-can-38)).
- **Operator-run deploys:** Production deploys remain operator-triggered via Wrangler rather than auto-deployed from GitHub Actions, trading automation convenience for stronger credential isolation.

## When to Revisit

We would revisit this decision if:

1. Carbon Mine adopts a unified self-hosted or Kubernetes platform that already provides low-latency webhook ingress, transactional per-repository state, exact retry timers, and edge SVG hosting under one operational model.
2. canary's repository count, request volume, or SQLite storage needs outgrow Durable Object limits or free/low-tier pricing in a way that favors a different runtime.
3. Compliance or data-residency requirements prohibit hosting webhook metadata (delivery IDs, PR numbers, comment IDs) on Cloudflare.
4. canary evolves to require heavy local compute (e.g., running large compilers or models directly in-process), which should live behind an isolated worker rather than inside the webhook Worker.

## Related docs

- [Architecture](../architecture.md)
- [Operator guide](../operations.md)
- [ADR index](README.md)
