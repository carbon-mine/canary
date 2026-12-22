# Contributing to canary

Use [issues](https://github.com/carbon-mine/canary/issues) to discuss a change. Describe the pull request that motivated it, what a contributor would see and when canary should stay quiet. Use a small fictional example if the original change is private.

## Check your branch

Use Node.js 22 or later. The initial repository check uses only built-in modules. From the repository root run

```sh
node scripts/check-repository.mjs
```

The check verifies the required guides and local Markdown file links. It does not test bot behavior.

## Open a pull request

1. Create a branch from the latest `main`. Keep each change focused.
2. Explain the expected behavior and how you verified it. Include a case that should stay quiet when changing a rule.
3. Ask a maintainer to review changes to permissions, deployment, data handling or review policy. Use synthetic fixtures and leave credentials and private logs out of commits.
4. Resolve review conversations and wait for **canary repository checks**. Maintainers use the squash merge queue, which reruns the gate on the integration commit.

Report vulnerabilities through the [security policy](SECURITY.md).
