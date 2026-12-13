# Thulir (துளிர்)

**Deterministic, git-branch-safe database seeding and test factories for TypeScript ORMs.**

Thulir lets you write one relational data story for local development, staging databases, and isolated integration tests — with **zero seed lockfiles**, **zero boilerplate factories for simple tables**, and a **zero-Node-API core** that runs identically in Node.js, Bun, Deno, and Cloudflare Workers (`workerd`).

> **v1 ORM support:** Drizzle ORM (`postgresql`, `sqlite`, `mysql`, Cloudflare D1, Durable Object SQLite, Hyperdrive `postgres.js`, Neon Serverless).

---

## Why Thulir?

- **Local == Staging Parity without Lockfiles**: Every cell derives its own isolated PRNG seed from `(rootSeed, rowPath, table, column)` using pure-JS 64-bit FNV-1a + SplitMix64. Adding columns, tables, or named cohorts on diverging git branches merges with **zero drift** on existing data.
- **Zero-Factory Day 1**: Pass raw Drizzle tables directly (`plan.addMany(users, 10)`). Built-in coherent heuristics align `firstName`/`lastName` → `email`/`username`, `name` → `slug`, `updatedAt >= createdAt`, `endsAt > startsAt`, and lifecycle timestamps automatically.
- **Lazy Cell DAG (`row`, `related()`, `children()`)**: Compute values in memory before SQL starts — 1:1 peers regardless of FK direction, multi-hop ancestor lookups, child-to-parent aggregates (`orders.totalCents`), async helpers behind sync Proxies (Suspense replay), and cell-level `CellCycleError` diagnostics.
- **Dataset-Free Correlated Data (`defineDataset`)**: Bind real arrays, JSON imports (`with { type: 'json' }`), async loaders, or library pickers directly to Drizzle columns with compile-time type safety and automatic override filtering.
- **Stateless Staging Sync (`mode: 'skipExisting'`)**: Hydrates pre-existing rows via `matchBy` / unique constraints / PKs so child tables link cleanly without overwriting human edits in staging.
- **Transactional Test Isolation (`withTestPlan`)**: Auto-synthesizes missing parent chains (`plan.add(orderItems)`), runs assertions inside a transaction, and rolls back automatically.
- **Edge & Serverless Native**: `@thulir/core` and `@thulir/drizzle` compile with `"types": []` (no `node:fs` or `node:crypto`), respect `dbLimits: { maxParams: 100 }` for Cloudflare D1, and handle non-transactional / sync-only drivers (`d1`, `durable-sqlite`, `neon-http`) automatically.

---

## Install

```bash
pnpm add -D thulir
# drizzle-orm is a peer dependency (>= 0.30.0)
```

---

## 60-Second Quickstart

```ts
// src/seed.ts
import { createThulir, defineFactory } from 'thulir/drizzle';
import * as schema from './db/schema';

const userFactory = defineFactory(schema.users, {
  matchBy: schema.users.email,
  columns: { role: 'member', status: 'active' },
  traits: {
    admin: { role: 'admin' },
    suspended: { status: 'suspended' },
  },
});

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [userFactory],
});

export const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  const admin = plan.add(userFactory.traits.admin, { orgId: acme, email: 'admin@acme.com' });
  const members = plan.addMany(userFactory, 5, { orgId: acme });

  // Scoped FK inheritance binds `assigneeId` automatically inside forEach
  plan.forEach([admin, members], () => {
    plan.addMany(schema.tasks, { min: 1, max: 4 }, { orgId: acme });
  });
});

// Seed local DB:
await thulir.runScenario(db, localDev, { mode: 'reset' });
```

And in tests, reuse the exact same factories with automatic rollback and parent synthesis:

```ts
// src/app.test.ts
await thulir.withTestPlan(db, { seed: 'suspended-test' }, async (tx, plan) => {
  // Auto-synthesizes parent organization on push() and rolls back after assertions
  const user = plan.add(userFactory.traits.suspended);
  const seeded = await plan.push();

  const res = await app.request(`/users/${seeded.get(user).id}/tasks`, { method: 'POST' });
  expect(res.status).toBe(403);
});
```

---

## Documentation

| Guide                                                      | Covers                                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Getting Started](./docs/getting-started.md)               | Day-1 single file → Day-60 modular `src/seed/` layout                                                        |
| [Data Engine](./docs/data-engine.md)                       | Precedence stack, `defineFactory`, `matchers`, `defineDataset`, `related()`/`children()`, `CellCycleError`   |
| [Plans & Scenarios](./docs/plans-and-scenarios.md)         | `forEach`, scoped FKs, `connect` (M:N), `pickFrom`, `fillRemaining`, circular FKs, `withTestPlan`            |
| [Determinism & Staging](./docs/determinism-and-staging.md) | HD seed derivation, git merge safety, `referenceDate`, seed rotation, `mode: 'skipExisting'`                 |
| [CLI Reference](./docs/cli.md)                             | `thulir run`, `dry-run`, `validate`, `inspect`, auto-discovery, production guard                             |
| [Cloudflare D1 & DO SQLite](./docs/cloudflare-d1.md)       | `dbLimits: { maxParams: 100 }`, `getPlatformProxy()`, Durable Object SQLite per-tenant seeding               |
| [Serverless Postgres](./docs/postgres.md)                  | Cloudflare Workers with Hyperdrive (`postgres.js`) & Neon (`neon-http` / `neon-serverless`) + Docker Compose |

---

## Examples

| Example                                                                                | Runtime & Database                            | Highlights                                                                |
| -------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------- |
| [`examples/hono-drizzle`](./examples/hono-drizzle)                                     | Node.js + `node:sqlite`                       | Zero-infra starter, `withTestPlan`, `orgGeoDataset` JSON import, CLI      |
| [`examples/cloudflare-d1`](./examples/cloudflare-d1)                                   | Cloudflare Workers + D1                       | `drizzle-orm/d1`, `dbLimits: { maxParams: 100 }`, `getPlatformProxy()`    |
| [`examples/cloudflare-d1-do`](./examples/cloudflare-d1-do)                             | Cloudflare Workers + D1 + DO SQLite           | Global D1 orgs + per-org `WorkspaceDO` (`drizzle-orm/durable-sqlite`)     |
| [`examples/cloudflare-postgres-hyperdrive`](./examples/cloudflare-postgres-hyperdrive) | Cloudflare Workers + Hyperdrive + Postgres 17 | `drizzle-orm/postgres-js`, Docker Compose, `withTestPlan`, `skipExisting` |
| [`examples/cloudflare-postgres-neon`](./examples/cloudflare-postgres-neon)             | Cloudflare Workers + Neon Serverless          | `neon-http` + `neon-serverless` Pool, Docker Compose Postgres + `wsproxy` |

---

## License

[MIT](./LICENSE)
