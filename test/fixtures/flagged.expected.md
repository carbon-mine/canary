<!-- carbon-mine-canary:review:v1 -->
### canary · Needs owner review

<img src="https://carbon-mine-canary.naphadeatharv.workers.dev/art/status.svg?sensitivity=high&readiness=needs-review&findings=1" alt="Sensitivity: HIGH | PR Readiness: NEEDS REVIEW" width="460" />

Sensitive areas changed. Have a maintainer review the flagged files below and confirm each change is intentional before merging.

Revision: [aaaaaaaa](https://github.com/example/canary/pull/17/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) · Sensitivity: **HIGH** · Readiness: **NEEDS REVIEW**

<img src="https://carbon-mine-canary.naphadeatharv.workers.dev/art/canary/flagged.svg?sensitivity=high" alt="canary animated status: Needs owner review" width="420" />

#### What needs attention

- **[HIGH]** Does this change which code or dependencies run in CI or production?
  - *What to do:* Confirm release gates, pinned dependencies, and deployment bindings remain intact.
  - <code>.github/workflows/ci.yml</code> · [View diff](https://github.com/example/canary/compare/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb...aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) · [Current file](https://github.com/example/canary/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/.github/workflows/ci.yml)

<sub>Advisories are informational — GitHub branch rules and checks govern merging. Reply here if a flag doesn't apply.</sub>
