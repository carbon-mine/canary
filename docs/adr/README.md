# Architecture Decision Records

This directory records durable architectural decisions for **canary**. Each record captures the context, options compared, tradeoffs, and conditions that would prompt revisiting the decision.

## Index

| ADR | Title | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-hosting-worker-vs-actions.md) | Hosting canary on Cloudflare Workers + SQLite Durable Objects vs. GitHub Actions | Accepted | 2026-12-23 |

## Related docs

- [Architecture](../architecture.md) — current data flow, module responsibilities, and design invariants.
- [Operator guide](../operations.md) — deployment, health checks, rollback, and onboarding.
- [Policy promotion](../policy-promotion.md) — activation records, self-policy protection, and onboarding defaults.
