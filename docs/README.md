# Thulir Documentation

- [Getting Started](./getting-started.md) — Day-1 single file → Day-60 modular `src/seed/` layout
- [Data Engine & Cell DAG](./data-engine.md) — Precedence stack, `defineFactory`, `matchers`, `defineDataset`, `related()`/`children()`, `CellCycleError`, Suspense async replay
- [Plans, Scenarios & Test Isolation](./plans-and-scenarios.md) — `forEach`, scoped FK inheritance, M:N `connect`, `pickFrom`, `fillRemaining`, circular FKs, `withTestPlan`
- [Determinism, Git Branching & Staging Sync](./determinism-and-staging.md) — HD seed derivation, zero-conflict git merges, `referenceDate`, seed rotation, stateless `mode: 'skipExisting'`
- [CLI Reference](./cli.md) — `thulir run`, `dry-run`, `validate`, `inspect`, auto-discovery, production guard
- [Cloudflare Workers: D1 & Durable Object SQLite](./cloudflare-d1.md) — `dbLimits: { maxParams: 100 }`, `getPlatformProxy()`, and per-tenant DO SQLite seeding
- [Serverless PostgreSQL on Cloudflare Workers](./postgres.md) — Hyperdrive (`postgres.js`) & Neon (`neon-http` / `neon-serverless` Pool) with Docker Compose
