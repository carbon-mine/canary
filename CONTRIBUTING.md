# Contributing to canary

Use [issues](https://github.com/carbon-mine/canary/issues) to discuss a change. Describe the pull request that motivated it, what a contributor would see and when canary should stay quiet. Use a small fictional example if the original change is private.

For architecture and repository conventions, see [AGENTS.md](AGENTS.md) and [docs/architecture.md](docs/architecture.md).

## Check your branch

Use Node.js 22 or later. From the repository root run

```sh
npm ci
npm run verify
npm run replay -- test/fixtures/flagged.json
```

The offline suite uses fictional pull requests and mocked GitHub responses. Run the replay command with `--format markdown` after the fixture path to see the advisory that would be posted. Add `--plain` to preview the plain-text ASCII fallback instead of embedded SVG artwork. An empty Markdown result means the pull request stays quiet. Review changes to the expected fixture files alongside changes to the rules.

## Rules and sensitivity levels

Each rule may specify an explicit `sensitivity` level:

- `critical` — auth, permissions, access control, security, or data-egress boundaries
- `high` — CI/workflows, releases, policy, state handling, migrations, or public contracts
- `medium` — documentation, public claims, UI/comment formatting, or routine config
- `low` — minor policy-tracked paths needing only a light skim

When `sensitivity` is omitted, `src/policy.ts` infers a level from the rule's `id` and `category`.

Path matching is case-sensitive. A single `*` matches within a path segment and `**` as an entire segment matches across directories. For example, `docs/**/policy.yml` matches `docs/policy.yml` and nested policy files. Write `\*` to match a literal star. Renames are evaluated at both paths, and removed files are linked on the base side.

## Visual SVG verification

When changing `src/art.ts` or `src/comment.ts`, inspect both the dark and light theme rendering of `/art/canary/<state>.svg` and `/art/status.svg` (or generated SVG output) as well as the `--plain` replay output. Keep branding lowercase `canary`, ensure untrusted paths remain escaped, and verify layout legibility without relying on color alone.

## Open a pull request

1. Create a branch from the latest `main`. Keep each change focused.
2. Explain the expected behavior and how you verified it. Include a case that should stay quiet when changing a rule.
3. Ask a maintainer to review changes to permissions, deployment, data handling or review policy. Use synthetic fixtures and leave credentials and private logs out of commits.
4. Resolve review conversations and wait for **canary repository checks**. Maintainers use the squash merge queue, which reruns the gate on the integration commit.

Report vulnerabilities through the [security policy](SECURITY.md).
