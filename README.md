<img src="assets/branding/canary-tuft.png" width="80" height="80" alt="Yellow canary with a feather tuft">

# canary

canary is Carbon Mine’s pull request bot. It helps maintainers review changes and gives contributors clear feedback on their pull requests.

**Project status** — [Installable GitHub App](https://github.com/apps/carbon-canary) with a rules-only pilot on this repository. Carbon Mine operates the hosted instance.

## What canary will do

A small change can make a big promise. A setup guide might start describing a manual restore as automatic, or a workflow edit might change who can publish a release. canary will point to the affected lines, explain which project rule applies and ask a specific question.

An example of the intended feedback:

> **canary · Owner review suggested**
>
> The release workflow now publishes artifacts from another branch.
> Should builds from that branch be distributed to users?

canary will update the same comment as the pull request changes. Routine changes should stay quiet. Reviewers keep responsibility for decisions, and GitHub enforces merge requirements.

## Working on canary

Run `npm ci` and `npm run verify` on Node.js 22 or later. Then try `npm run replay -- test/fixtures/flagged.json` and `npm run replay -- test/fixtures/quiet.json`. Replay works offline. See the [operator guide](docs/operations.md) for setup and the [contribution guide](CONTRIBUTING.md) for changes. For sensitive reports, follow the [security policy](SECURITY.md).
