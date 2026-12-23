# Carbon Panel Policy Audit (CAN-15)

This document reconciles the live **canary** advisory policy for `carbon-mine/carbonpanel` against verified repository paths and documents remaining owner sign-off items.

- **Target repository:** `carbon-mine/carbonpanel` (immutable repository ID `1369132627`)
- **Audited HEAD:** `756e8680180e82ebb27648b6789bebbdd4934437`
- **Advisory mode:** Informational only — canary never bypasses GitHub branch protections or required CI checks.

See [policy-promotion.md](policy-promotion.md) for activation records and promotion rules, [operations.md](operations.md) for Panel advisory rollout and rollback procedures, and [architecture.md](architecture.md) for runtime invariants.

## Alignment with Panel `REVIEW.md`

Panel's `REVIEW.md` explicitly states:

> *"There are no lenses yet for workflow and release changes."*

canary's deterministic path coverage complements `REVIEW.md`—especially for workflow and release changes—without altering Panel's existing review dispatch, CODEOWNERS, or merge controls.

## Category-to-path audit

canary normalizes the 4 legacy rhetorical policy prompts to clear, declarative wording via `CLEAR_COPY` in [src/comment.ts](../src/comment.ts). Each category maps to verified paths observed at the audited HEAD.

| Advisory category | Sensitivity | Declarative title (`CLEAR_COPY`) | Verified paths |
| --- | --- | --- | --- |
| CI & release workflows | `high` | CI & release workflows changed | `.github/workflows/**` (32 workflows observed, including `ci.yml`, `cd.yml`, `release.yml`, `toolchain-policy.yml`, `ruleset-drift.yml`, etc.) |
| Authentication & access control | `critical` | Authentication & access control changed | `internal/auth/**` (`oidc.go`, `password.go`, `totp.go`, `two_factor.go`, `manager.go`, `throttle.go`, etc.) |
| Database & upgrade behavior | `high` | Database & upgrade behavior changed | `internal/db/**` (`migrations.go`, `backups.go`, `archive_import.go`, `idempotency.go`, `models.go`, etc.), `docker-compose.yml` |
| Public API contract | `high` | Public API contract changed | `proto/**` |

Docker and Compose rules (`docker-compose.yml`) remain confined to Panel's policy entry and do not carry over to other repositories (for example, [desktop-policy.json](../test/fixtures/desktop-policy.json) omits Docker and database migration rules).

### Detailed category notes

#### 1. CI & release workflows (`high`)

- **Legacy prompt:** *"Does this change who can review, merge, build or publish a release?"*
- **Declarative wording (`CLEAR_COPY`):**
  - *Title:* CI & release workflows changed
  - *Check:* Verify required checks, token permissions, and how releases are built or published remain safe.
- **Verified paths:** `.github/workflows/**` (32 workflows observed, including `ci.yml`, `cd.yml`, `release.yml`, `toolchain-policy.yml`, `ruleset-drift.yml`, etc.).
- **Positive example:** Modifying `.github/workflows/ci.yml` triggers a `high` finding.
- **Negative (quiet) example:** Fixing a typo under `docs/` does not match and stays quiet.
- **Rename / delete handling:** Renaming a workflow file out of `.github/workflows/**` or deleting it keeps the base-side flag via `previousPaths`.

#### 2. Authentication & access control (`critical`)

- **Legacy prompt:** *"Does this change who can sign in or perform an operation?"*
- **Declarative wording (`CLEAR_COPY`):**
  - *Title:* Authentication & access control changed
  - *Check:* Verify sign-in flows, role/permission checks, and authorization boundaries stay enforced.
- **Verified paths:** `internal/auth/**` (`oidc.go`, `password.go`, `totp.go`, `two_factor.go`, `manager.go`, `throttle.go`, etc.).
- **Positive example:** Modifying `internal/auth/oidc.go` or `internal/auth/manager.go` triggers a `critical` finding.
- **Negative (quiet) example:** Fixing a typo under `docs/` does not match and stays quiet.
- **Rename / delete handling:** Moving a file out of `internal/auth/**` or deleting it keeps the base-side flag via `previousPaths`.

#### 3. Database & upgrade behavior (`high`)

- **Legacy prompt:** *"Does this change how existing installs are upgraded or how persistent data is handled?"*
- **Declarative wording (`CLEAR_COPY`):**
  - *Title:* Database & upgrade behavior changed
  - *Check:* Verify existing installs upgrade cleanly, persistent data is preserved, and rollback stays safe.
- **Verified paths:** `internal/db/**` (`migrations.go`, `backups.go`, `archive_import.go`, `idempotency.go`, `models.go`, etc.) and `docker-compose.yml` (Panel-only).
- **Positive example:** Modifying `internal/db/migrations.go` or `docker-compose.yml` triggers a `high` finding.
- **Negative (quiet) example:** Fixing a typo under `docs/` does not match and stays quiet.
- **Rename / delete handling:** Moving a file out of `internal/db/**` or deleting `internal/db/**` files or `docker-compose.yml` keeps the base-side flag via `previousPaths`.

#### 4. Public API contract (`high`)

- **Legacy prompt:** *"Does the change alter a public API contract?"*
- **Declarative wording (`CLEAR_COPY`):**
  - *Title:* Public API contract changed
  - *Check:* Verify request/response compatibility and whether clients or docs need updating.
- **Verified paths:** `proto/**`.
- **Positive example:** Modifying a definition under `proto/**` triggers a `high` finding.
- **Negative (quiet) example:** Fixing a typo under `docs/` does not match and stays quiet.
- **Rename / delete handling:** Moving a file out of `proto/**` or deleting it keeps the base-side flag via `previousPaths`.

## Rename and deletion mechanics

In [src/policy.ts](../src/policy.ts), `evaluate` collects both current paths (`added`, `modified`, `renamed` destination) and prior paths (`removed` path and `previousPath` from renames) before matching rules with case-sensitive globs (`pathMatcher`). Any matched path not present in the current PR head is recorded in `previousPaths`, and [src/comment.ts](../src/comment.ts) renders it with a `Base file` link pointing at the PR base commit SHA so removals and moves out of sensitive directories remain visible during review.

## Pending owner decisions / blockers

The following items remain open and require maintainer input before this audit is closed:

1. **Named policy maintainer per path group:** Assign an accountable owner for each of the 4 path groups (`.github/workflows/**`, `internal/auth/**`, `internal/db/**` + `docker-compose.yml`, and `proto/**`).
2. **Active path globs vs. test/fixture paths:** Confirm formal owner sign-off on the final active path globs—specifically whether test files such as `internal/auth/*_test.go` or `internal/db/*_test.go` should remain flagged under the directory globs or be excluded.
3. **`REPOSITORY_POLICIES` secret copy update:** Confirm when the deployed `REPOSITORY_POLICIES` secret itself will be rotated to use the declarative wording directly. In the meantime, `CLEAR_COPY` in [src/comment.ts](../src/comment.ts) normalizes the 4 legacy prompts at render time.
4. **Additional path-group candidates from live Pass-2 audit (CAN-73):** Evaluate adding `internal/minecraft/**` (observed in PR `#1094` — `os.Root` archive confinement in `NormalizeDatapackArchive`) and `internal/review/**` (observed in PR `#1092` — loopback request guard) to the Panel policy globs once maintainers confirm scope.
