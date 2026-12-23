# Thulir Documentation

## Guide

- [Getting Started](./getting-started.md) — Day-1 single file → Day-60 modular `src/seed/` layout
- [Plans, Scenarios & Tests](./plans-and-scenarios.md) — `forEach`, scoped FK inheritance, M:N `connect`, `pickFrom`, `fillRemaining`, circular FKs, `withTestPlan`
- [Factories, Matchers & Datasets](./customizing-data.md) — `defineFactory`, traits, project-wide `matchers`, and column-bound `defineDataset`
- [Seeding a Shared Staging Database](./staging.md) — `skipExisting`, naming databases, running from CI
- [Better Auth: Users Who Can Sign In](./better-auth.md) — password accounts for seeded users
- [CLI Reference](./cli.md) — `thulir run` (`--dry-run`), `validate`, `inspect`, auto-discovery, production guard
- [Cloudflare Workers: D1 & Durable Object SQLite](./cloudflare-d1.md) — `dbLimits: { maxParams: 100 }`, `getPlatformProxy()`, and per-tenant DO SQLite seeding

## Tutorials

- [Overview](./tutorials/index.md) — a blog, a shop, and two branches sharing a staging database

## Under the Hood

- [Determinism, Git Branching & Staging Sync](./determinism-and-staging.md) — HD seed derivation, zero-conflict git merges, `referenceDate`, seed rotation, stateless `mode: 'skipExisting'`
- [Data Engine & Cell DAG](./data-engine.md) — Precedence stack, built-in heuristics, 3-state lazy Cell DAG, `CellCycleError`, Suspense async replay
