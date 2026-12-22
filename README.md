# Canary

Canary is a pull request assistant for [Carbon Mine](https://github.com/carbon-mine). Its job is to help contributors spot changes that need a project owner's judgment.

**Project status** — Early development. This repository contains the contributor guides and repository checks. The GitHub App is not running yet.

## What Canary will do

A small change can make a big promise. A setup guide might start describing a manual restore as automatic, or a workflow edit might change who can publish a release. Canary will point to the affected lines, explain which project rule applies and ask a specific question.

An example of the intended feedback:

> **Canary · Owner review suggested**
>
> The release workflow now publishes artifacts from another branch.
> Should builds from that branch be distributed to users?

Canary will update the same comment as the pull request changes. Routine changes should stay quiet. Reviewers keep responsibility for decisions, and GitHub enforces merge requirements.

## Working on Canary

Start with the [contribution guide](CONTRIBUTING.md). For sensitive reports, follow the [security policy](SECURITY.md).
