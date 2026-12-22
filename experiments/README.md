# Clef shadow replay

This local Worker compares Cloudflare Clef 2 decisions with and without an explicit owner-review policy. It submits four fixed synthetic cases. The canary webhook Worker deploys separately and has no inference binding.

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
