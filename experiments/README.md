# Clef shadow replay & bounded context pipeline

This local Worker compares Cloudflare Clef 2 decisions with and without an explicit owner-review policy. It submits four fixed synthetic cases. The canary webhook Worker deploys separately and has no inference binding.

See [docs/architecture.md](../docs/architecture.md) for how this optional experimental path stays isolated from the deterministic rules engine.

## Clef 2 local shadow replay

Run against the remote Workers AI binding from an authenticated Wrangler session.

```sh
npm ci
npm exec -- wrangler dev --config wrangler.clef.jsonc --ip 127.0.0.1 --port 54833
```

Request one fixture at a time. Use `mode=diff` to send only evidence and `mode=policy` to add the fixed policy text.

```sh
curl 'http://127.0.0.1:54833/release-permission?mode=policy'
```

| Case | Expected decision |
| --- | --- |
| `release-permission` | `owner` |
| `routine-punctuation` | `routine` |
| `public-promise` | `owner` |
| `insufficient-evidence` | `unknown` |

A smoke run selected the expected choice on all four cases in each mode and reported 2,100 input tokens across eight requests. The outcome exercises the interface and the abstention option. These obvious examples do not measure the added value of policy context or establish model accuracy on real pull requests.

The runner accepts no external evidence. To evaluate real PRs separately, freeze an approved, labeled public fixture set and review it for secrets before making model calls. Keep its owner decisions out of the request.

## Bounded public context pipeline (`src/context.ts`)

To move safely beyond toy snippets without weakening deterministic rules or leaking private data, the context pipeline enforces strict fail-closed boundaries before any model call is constructed:

1. **Public visibility check:** Only repositories explicitly verified as public are eligible. Private or unknown visibility stops context assembly immediately.
2. **Opt-in gate:** Semantic context generation is off by default and requires explicit per-repository/run opt-in.
3. **Expanded secret detection:** Candidate diff hunks, paths, and references are screened against expanded secret patterns (private keys, GitHub tokens, API keys, cloud credentials, bearer tokens, etc.) and rejected before leaving the trust boundary.
4. **Deterministic hunk IDs:** Included diff hunks receive stable, deterministic identifiers derived from their path and location so citations can be verified programmatically.
5. **Trusted base-revision references:** Policy and contextual references are resolved against the trusted base revision rather than untrusted PR-head edits.
6. **Token budgeting & partial coverage reporting:** Input size is capped within a strict token budget; when content is trimmed or omitted, coverage is explicitly marked partial so abstention remains transparent.
7. **`BudgetTracker`:** Tracks cumulative token usage across requests to enforce hard upper bounds during evaluation or shadow runs.
8. **Hunk-ID verification in `clefResult`:** Responses citing hunk IDs are validated against the exact set of IDs supplied in the request so fabricated or hallucinated citations are rejected.
9. **`combineAssessment`:** Merges deterministic policy findings with bounded semantic output without ever clearing, suppressing, or downgrading an explicit rule finding.
