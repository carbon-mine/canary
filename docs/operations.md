# Operating canary

The rules-only pilot accepts signed pull request and push events from the configured installation of the canary repository. Shadow mode writes assessment metadata to Worker logs. Comments mode can publish on one designated pilot pull request. Native GitHub protections and CI are independent.

## Deployment

1. Run `npm ci` and `npm run verify` from a clean checkout. Deploy staging with `npm exec wrangler deploy -- --env staging`. Check `/health` and confirm unsigned deliveries are rejected when the webhook secret is configured.
2. Configure the GitHub App to send JSON to `/github/webhook` on the deployed Worker. Select only the canary repository. Subscribe to Pull request events. The comment pilot uses Pull requests read and write on this repository and Metadata read. GitHub returned 403 to the installed app when the pilot used Issues write with Pull requests read. Keep Contents and Issues access off. Scheduled reconciliation covers changes that do not emit a pull request event.
3. Use the runtime secret store for `APP_KEY` (unencrypted PKCS#8 PEM) and `WEBHOOK_SECRET`. Configure `APP_ID`, `APP_SLUG`, `REPO_ID` and `INSTALLATION_ID`. Record which installation owns the pilot. Keep the app off branch-protection bypass lists.
4. Verify a real pull request delivery in shadow mode. Run the sensitive and routine fixture cases. For the designated test PR only, deploy with `REVIEW_MODE=comments` and `DOGFOOD_PR` set to its number. Verify the app author, then push an ordinary-only change and check that the same comment is updated.

The pilot example is [PR #5](https://github.com/carbon-mine/canary/pull/5). The production configuration defaults to shadow. A later deployment from the checked-in configuration returns the pilot to shadow. No provider credential is required for rules-only operation.

## Add a repository for shadow evaluation

Review the repository policy and record the approval before activating it. The [policy registry example](../test/fixtures/repository-policies.json) is synthetic. Use the immutable GitHub repository ID, its app installation ID and the reviewed policy commit in `policyRevision`. Keep the approved rules in the same registry entry. The revision is an operator-supplied reference for audit logs. The Worker evaluates the deployed rules.

Run `npm run build` and `npm run policy:check -- path/to/repository-policies.json`. Set `REPOSITORY_POLICIES` in the Worker deployment configuration using the approved JSON. The v1 registry supports only disabled and shadow modes. An omitted mode is disabled, and an invalid registry leaves additional repositories inactive. Keep the JSON under 5 KB.

Install the app only on selected repositories. For an approved repository, set its entry to shadow and deploy. Confirm a real assessment names the expected repository, head, base and policy revision. The assessment log records coverage counts and processing time. Draft records skip file reads. Stale assessments record a retry event. Compare logged revisions with the current PR before using the result. Shadow jobs request read-only tokens scoped to the one repository and produce logs. Disable an entry to stop its work while leaving the other repositories active. The existing canary installation keeps its original state key.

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

## Recovery

For an incident, redeploy with `REVIEW_MODE=disabled` or suspend the app installation at GitHub. Check current PRs and delete or correct stale pilot comments through GitHub. If a compatible Worker revision can be restored, record the rollback and bring the app back in shadow mode. A Worker rollback does not restore database state.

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
