# Policy Promotion & Governance

This document defines how canary policies are versioned, approved, promoted, rolled back, and scoped across Carbon Mine repositories (CAN-18).

See [operations.md](operations.md) for deployment commands and [architecture.md](architecture.md) for runtime invariants.

## Organization baseline vs. per-repository additions

canary separates its built-in self-policy from additional repository policies:

- **Self-policy (`carbon-mine/canary`):** Compiled into `src/policy.ts` as `selfPolicy`. It guards canary's own GitHub access (`src/github.ts`, `src/worker.ts`), policy/scope code (`src/policy.ts`, `src/scope.ts`), Durable Object state (`src/repository.ts`), CI/release files, comment rendering (`src/comment.ts`, `src/art.ts`), and bounded context modules (`src/context.ts`, `src/clef-replay.ts`).
- **Additional repositories (`REPOSITORY_POLICIES` v1):** Supplied as a validated JSON document in Worker configuration (maximum 5 KB, up to 20 entries, `carbon-mine/*` only). Each entry defines its own isolated rule set—rules from one repository never apply automatically to another.
  - Only `disabled` and `shadow` modes are accepted in v1 (omitting `mode` defaults to `disabled`).
  - Write-capable advisory comments require separate, explicit publisher configuration (for example, `PANEL_ADVISORY` and `PANEL_ADVISORY_SCOPE` for `carbon-mine/carbonpanel`).
  - Invalid registry JSON fails closed: additional repositories stay inactive while `carbon-mine/canary` keeps its established state key and policy.

## Activation record

Before promoting a repository from `disabled` to `shadow` (or updating an approved policy), record an activation record in the change/PR description or operator log with the following fields:

| Field | Requirement | Purpose |
| --- | --- | --- |
| `repositoryId` | Immutable positive integer from GitHub | Prevents name-squat/rename drift during webhook routing. |
| `installationId` | Positive integer matching the GitHub App installation | Pins webhook acceptance and token minting to the approved install. |
| `fullName` | Lowercase `carbon-mine/<repo>` | Human-readable scope check paired with `repositoryId`. |
| `policyRevision` | Exact 40-character lowercase hex commit SHA | Operator-supplied audit reference logged on every `assessment` event. |
| `version` | Schema version (`1`) | Ensures fail-closed validation against `REPOSITORY_POLICIES` v1. |
| `bundleDigest` | SHA-256 checksum of the approved policy JSON / Worker bundle | Supports exact rollback verification and change auditing. |
| `mode` | `disabled` or `shadow` | Explicit rollout state; write scopes are never implicit in `REPOSITORY_POLICIES`. |
| `approvalNote` | Link/note identifying maintainer approval & date | Captures human sign-off prior to activation. |

**Semantic / inference tracking (separate, off by default):** Deterministic rules are always the authoritative baseline. Any experimental semantic/inference evaluation (such as Clef 2 shadow replay in [experiments/README.md](../experiments/README.md)) must be tracked separately from deterministic policy activation, remains **off by default** in the hosted Worker, and may never weaken or suppress deterministic rule matches.

## Self-policy protection

Pull requests that modify `src/policy.ts`, `src/scope.ts`, `.github/workflows/**`, or `wrangler.jsonc` are always evaluated under the **currently deployed** policy revision—never the PR branch's proposed rules.

- Merging a PR that relaxes `selfPolicy` or scope validation does **not** promote that change automatically.
- Promotion requires a separate, operator-run deployment after review and verification (`npm run verify`, staging check, then production deploy).
- Rule checks against `src/policy.ts` and `src/scope.ts` (`review-policy`) ensure maintainers explicitly review any attempt to narrow coverage or widen permissions.

## Policy-only update & rollback walkthrough

When updating or reverting rules for an additional repository without changing evaluator code:

1. **Archive the previous approved record:** Save the currently deployed `REPOSITORY_POLICIES` JSON, its SHA-256 digest, and the recorded `policyRevision`.
2. **Edit the policy JSON:** Update the target repository entry (including its new reviewed 40-character `policyRevision` SHA). Leave unrelated repository entries untouched.
3. **Validate locally:** Run:

   ```sh
   npm run policy:check -- path/to/repository-policies.json
   ```

   Fix any validation errors before deploying. Confirm the file stays under 5 KB and that no rule uses unsafe relative paths or unexpected modes.
4. **Update Worker configuration (no evaluator rebuild needed):** Deploy the updated `REPOSITORY_POLICIES` value using the existing verified Worker bundle (or pause just the affected entry by setting `mode: "disabled"`).
5. **Reconcile open PRs:** Wait for the next 30-minute reconciliation cron—or redeliver a signed installation-added event for an active scope—and verify in Worker logs that `assessment` events emit the new `policyRevision` with expected coverage counts and zero unexpected errors.
6. **Rollback (if needed):** Restore the archived `REPOSITORY_POLICIES` JSON and previous `policyRevision` digest, re-validate with `npm run policy:check`, redeploy configuration, and confirm the next reconciliation logs the reverted `policyRevision`.

## Onboarding defaults

| Repository | Default mode | Policy source | Rule scope notes |
| --- | --- | --- | --- |
| `carbon-mine/canary` | `shadow` (designated dogfood PR optional via `DOGFOOD_PR`) | Compiled `selfPolicy` in `src/policy.ts` | Guards GitHub access, policy/scope, Durable Object state, CI/release, comments/art, and bounded context. Legacy DO state key (`repositoryId`) retained. |
| `carbon-mine/carbonpanel` | `shadow` (advisory comments opt-in via `PANEL_ADVISORY` + `PANEL_ADVISORY_SCOPE`) | `REPOSITORY_POLICIES` entry | Panel-specific rules (including Docker/migration coverage) stay confined to Panel. Separate write publisher registration (`canary-panel`). |
| `carbon-mine/carbon-desktop` | `disabled` | `REPOSITORY_POLICIES` entry (draft fixture: [desktop-policy.json](../test/fixtures/desktop-policy.json)) | Desktop-specific rules (instance isolation, launch permissions, updater/signing, desktop release, docs). Deliberately omits Panel-only Docker and database migration rules. |

## Related docs

- [Operator guide](operations.md) — deployment, health checks, rollback runbook, and shadow capture inspection.
- [Architecture](architecture.md) — design invariants and data flow.
- [ADR 0001](adr/0001-hosting-worker-vs-actions.md) — hosting tradeoffs behind operator-run deploys and durable state.
- [Experiments](../experiments/README.md) — isolated Clef 2 shadow replay pipeline.
