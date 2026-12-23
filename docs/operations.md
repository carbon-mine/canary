# Operating canary

The rules-only pilot accepts signed pull request and push events from the configured installation of the canary repository. Shadow mode writes assessment metadata to Worker logs. Comments mode can publish on one designated pilot pull request. Native GitHub protections and CI are independent.

See the [architecture guide](architecture.md) for the request flow, Durable Object layout, and design invariants. For policy approval, activation records, and promotion rules, see [policy-promotion.md](policy-promotion.md). For the Carbon Panel charter reconciliation audit, see [panel-policy-audit.md](panel-policy-audit.md). For hosting rationale, see the [ADR index](adr/README.md).

## Deployment

1. Run `npm ci` and `npm run verify` from a clean checkout. Deploy staging with `npm exec wrangler deploy -- --env staging`. Check `/health` and confirm unsigned deliveries are rejected when the webhook secret is configured.
2. Configure the GitHub App to send JSON to `/github/webhook` on the deployed Worker. Select only the canary repository. Subscribe to Pull request events. The comment pilot uses Pull requests read and write on this repository and Metadata read. GitHub returned 403 to the installed app when the pilot used Issues write with Pull requests read. Keep Contents and Issues access off. Scheduled reconciliation covers changes that do not emit a pull request event.
3. Use the runtime secret store for `APP_KEY` (unencrypted PKCS#8 PEM) and `WEBHOOK_SECRET`. Configure `APP_ID`, `APP_SLUG`, `REPO_ID` and `INSTALLATION_ID`. Record which installation owns the pilot. Keep the app off branch-protection bypass lists.
4. Verify a real pull request delivery in shadow mode. Run the sensitive and routine fixture cases. For the designated test PR only, deploy with `REVIEW_MODE=comments` and `DOGFOOD_PR` set to its number. Verify the app author, then push an ordinary-only change and check that the same comment is updated.

The pilot example is [PR #5](https://github.com/carbon-mine/canary/pull/5). The production configuration defaults to shadow. A later deployment from the checked-in configuration returns the pilot to shadow. No provider credential is required for rules-only operation.

## Cloudflare health & staging verification

- **Production Worker:** `carbon-mine-canary`
- **Staging Worker:** `carbon-mine-canary-staging` (deploy with `npm exec wrangler deploy -- --env staging`)
- **Health endpoint:** `GET /health` returns `{ service: "canary", ok: true, mode, ... }` (mode reflects the active deployment configuration when emitted).
- **Inspect secrets without revealing values:** run `npm exec wrangler secret list` (or add `--env staging`) to confirm required runtime secrets (`APP_KEY`, `WEBHOOK_SECRET`, and optionally `PANEL_ADVISORY`) are present.
- **Deploy check:** run `npm run verify`, deploy to staging first, confirm `/health` returns `200`, confirm unsigned `POST /github/webhook` returns `401`, and verify logs before deploying production with `npm exec wrangler deploy`.

## Animated SVG art endpoints

The Worker exposes theme-aware dark/light SVG endpoints used inside sticky advisory comments:

- `GET /art/canary/<state>.svg` — animated colored ASCII canary matching the current state (e.g., ready, review, draft/paused, incomplete, checking).
- `GET /art/status.svg` — visual sensitivity meter and PR readiness badge.

Optional environment configuration:

- `CANARY_ART_BASE_URL` — overrides the public base URL embedded in sticky comment image tags (useful when staging or custom domains serve the SVG endpoints).
- `CANARY_PLAIN_COMMENTS=1` — opts out of embedded SVGs and renders plain-text ASCII art instead. You can preview the same output locally with `npm run replay -- <fixture.json> --format markdown --plain`.

## First-comment behavior

To keep guidance visible at the top of a review thread, `pull_request.opened` events bypass the standard 4-second update debounce (`0ms` scheduling) so canary can claim the first comment slot ahead of slower bots when possible. Subsequent updates (`synchronize`, `edited`, etc.) remain debounced at 4 seconds to coalesce bursts of pushes.

GitHub orders PR conversation comments strictly by creation time. Pull requests opened **before** canary was installed on a repository (or before comments mode was enabled for that PR) cannot be retroactively moved to the first slot; canary's sticky comment will appear at the time it was first posted and update in place thereafter.

## GitHub App naming note

GitHub requires every GitHub App name and slug to be globally unique across all of GitHub. Because of that constraint, the hosted registrations use separate names even though every comment presents the lowercase product brand **canary**:

- `carbon-canary` — the read-only GitHub App registration (`https://github.com/apps/carbon-canary`).
- `canary-panel` — the separate write publisher GitHub App registration used exclusively for Carbon Panel advisory comments.

Comment ownership checks match `performed_via_github_app.id` first (falling back to `<slug>[bot]`), so sticky comment continuity is preserved if an App registration slug is ever renamed.

## Add a repository for shadow evaluation

Review the repository policy and record the approval before activating it. The [policy registry example](../test/fixtures/repository-policies.json) is synthetic. Use the immutable GitHub repository ID, its app installation ID and the reviewed policy commit in `policyRevision`. Keep the approved rules in the same registry entry. The revision is an operator-supplied reference for audit logs. The Worker evaluates the deployed rules.

Run `npm run build` and `npm run policy:check -- path/to/repository-policies.json`. Set `REPOSITORY_POLICIES` in the Worker deployment configuration using the approved JSON. The v1 registry supports only disabled and shadow modes. An omitted mode is disabled, and an invalid registry leaves additional repositories inactive. Keep the JSON under 5 KB.

Install the app only on selected repositories. For an approved repository, set its entry to shadow and deploy. Confirm a real assessment names the expected repository, head, base and policy revision. The assessment log records coverage counts and processing time. Draft records skip file reads. Stale assessments record a retry event. Compare logged revisions with the current PR before using the result. Shadow jobs request read-only tokens scoped to the one repository and produce logs. Disable an entry to stop its work while leaving the other repositories active. The existing canary installation keeps its original state key.

## Onboarding another repository (e.g., Carbon Desktop)

Start with a synthetic, **disabled** policy fixture isolated from other repositories' rules. For Carbon Desktop, see [desktop-policy.json](../test/fixtures/desktop-policy.json), which defines Desktop-specific rules (instance isolation, launch permissions, updater/signing, desktop release workflows, and docs) and deliberately omits Panel-only Docker or database migration rules.

Onboarding checklist:

1. Validate the draft registry locally with `npm run policy:check -- test/fixtures/desktop-policy.json` (or your reviewed copy).
2. Replace synthetic IDs with the immutable GitHub `repositoryId`, `installationId`, and reviewed 40-character commit SHA in `policyRevision`.
3. Keep `mode: "disabled"` until maintainer approval is recorded, then move to `mode: "shadow"` first.
4. Capture and inspect shadow logs against open PRs before proposing any separate write-scoped publisher.

## Panel advisory rollout

The main installation uses read-only credentials. The private advisory
publisher is installed only on Carbon Panel. Set the Worker secret
`PANEL_ADVISORY` to the Panel repository ID, publisher installation ID,
app ID, PKCS#8 private key, app slug, and designated PR number using the
keys `repositoryId`, `installationId`, `appId`, `appKey`, `appSlug`,
and `pullRequest`. The publisher requests a token for Panel only. With `PANEL_ADVISORY_SCOPE`
unset, it can publish on the designated PR. Set it to `repository` after
maintainer approval to extend advisory comments to all Panel PRs. A first
Panel advisory requires a complete changed-file inventory and a policy match.
Set the scope to `shadow` to pause Panel comments while assessments continue.
Existing comments stay on GitHub until an explicit cleanup.

To pause another repository independently, set only its registry entry to
`disabled`. To restore it, restore the previously approved entry and policy
revision. Use the next scheduled reconciliation or redeliver that repository's
signed installation-added event. The access-route log identifies which enabled
repository received the delivery. A repeated event can reconcile an active
scope and cannot revive a paused installation.

## Release candidate

A push to protected main builds a Worker bundle in GitHub Actions and tests that bundle in the simulated GitHub environment. The uploaded candidate includes the tested script, its SHA-256 checksum and its source commit. Download artifacts from a successful workflow run on main. Check the recorded revision against the run and run `sha256sum --check SHA256SUMS` before using the bundle. Hosted deployment is still operator-run.

## Rollback & forward repair runbook (CAN-38)

Use the least disruptive lever first when an incident affects assessments or published comments:

1. **Pause immediately:**
   - Pause all repositories by deploying with `REVIEW_MODE=disabled`, or
   - Pause only Carbon Panel comment writes (keeping shadow assessments running) by setting `PANEL_ADVISORY_SCOPE=shadow`, or
   - Suspend the affected GitHub App installation at GitHub if webhook traffic or token issuance must stop immediately.
2. **Assess impact:** Check Worker logs (`assessment`, `assessment_retry`, `assessment_stale`, `assessment_access_paused`) and inspect current open PRs. Delete or edit inaccurate comments manually through GitHub if required (remembering that deleting a sticky comment leaves a tombstone ID so canary will not repost it automatically).
3. **Choose rollback vs forward repair:**
   - **Compatible rollback:** Redeploy the previous known-good Worker bundle only if its Durable Object SQLite schema and migrations remain compatible. **Important:** Rolling back Worker code does **not** roll back SQLite state inside `RepositoryReview`.
   - **Forward repair:** If the issue involves stored state, schema expectations, or bad policy data, fix forward with a new reviewed commit, validate with `npm run verify`, deploy to staging first, and promote once verified.
4. **Reconcile before resuming:** Return the Worker in `shadow` mode first. Confirm `/health` is green, verify a clean reconciliation pass (either wait for the 30-minute cron or redeliver a signed installation-added event for an active scope), and compare logged revisions against open PRs before re-enabling comment writes.

### Recovery & schema compatibility (CAN-36)

Durable Object SQLite state inside `RepositoryReview` persists across code deploys. Schema versioning uses a `schema_meta` table tracked against `CURRENT_SCHEMA_VERSION = 1`:

- **Compatible code rollbacks succeed** when the target Worker bundle matches the stored schema version.
- **Incompatible downgrades fail closed** when stored `schema_meta` reports a schema version newer than the deployed code supports. This prevents an older Worker from corrupting stored sticky comment IDs, tombstones, or pending `generation` counters; use forward repair instead of forcing a downgrade.

### Outage recovery & independent merge path (CAN-47)

Verified active rulesets on `carbon-mine/canary`:

- **`Protect main` (`30215909`)** and **`Queue reviewed changes to main` (`30215914`)**, both with zero bypass actors.
- The sole required status check is **`canary repository checks`** (GitHub Actions app `15368`). **No** canary bot signal is required to merge, so maintainers can land recovery PRs through the normal review and merge queue even when canary is completely offline.

No live outage rehearsal timestamp is recorded here yet; use the staging verification and [rollback runbook](#rollback--forward-repair-runbook-can-38) when rehearsing recovery changes.

The repository object reconciles open pull requests every 30 minutes. An installation suspension pauses the affected work. Repository removal or uninstall clears the affected local queue and comment records. Restoring access asks GitHub for a fresh repository-scoped token before any assessment. A missing installation reported during token issuance pauses the scope until access is restored. API failures trigger bounded retries. Closed pull requests retire their work. The pilot stores delivery IDs, jobs and app comment IDs, without storing diffs or access tokens.

## Inspect a shadow capture

Use authenticated Wrangler and GitHub CLI sessions. This example captures only
assessment messages from the live tail. Stop the capture after a reconciliation
pass. Keep the capture in local operator storage.

```sh
node scripts/shadow-report.mjs capture carbon-mine-canary > assessments.ndjson

node scripts/shadow-report.mjs carbon-mine/carbonpanel <approved-policy-revision> assessments.ndjson
```

The report compares the selected policy's captured results with the open,
non-draft PRs listed by GitHub when the report starts. An omitted PR has no
current evidence in the capture. The report shows partial coverage explicitly.
The retry and stale counts describe the capture window, and `elapsedMs`
measures assessment processing time. GitHub listings and live tails can lag,
so check the current revision again before using a result to act on a PR.
