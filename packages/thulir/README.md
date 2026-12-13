# thulir (துளிர்)

Deterministic, git-branch-safe database seeding and test factories for TypeScript ORMs (Drizzle ORM in v1).

- **Zero lockfiles**: Hierarchical deterministic PRNG keeps local == staging parity across git branches and merges.
- **Zero-Node-API core**: Runs identically in Node.js, Bun, Deno, and Cloudflare Workers (`workerd`).
- **Drizzle-native DX**: Schema-bound `defineFactory`, `defineDataset`, `matchers`, `related()`/`children()` Cell DAG, `withTestPlan` rollbacks, stateless `skipExisting` hydration, and the `thulir` CLI (`run`, `dry-run`, `validate`, `inspect`).

## Install

```bash
npm install -D thulir
```

## Quick Example

```ts
// src/seed.ts
import { createThulir, defineFactory } from 'thulir/drizzle';
import * as schema from './db/schema';

const userFactory = defineFactory(schema.users, {
  matchBy: schema.users.email,
  columns: { role: 'member' },
  traits: { admin: { role: 'admin' } },
});

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [userFactory],
});

const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  const org = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  plan.add(userFactory.traits.admin, { orgId: org, email: 'admin@acme.com' });
  plan.addMany(userFactory, 5, { orgId: org });
});

await thulir.runScenario(db, localDev, { mode: 'reset' });
```

## Exports

- `thulir`: Core runtime-agnostic types & helpers (`SeedMode`, `CountSpec`, `Prng`, `CellCycleError`, etc.)
- `thulir/drizzle`: Drizzle ORM integration (`createThulir`, `defineFactory`, `defineDataset`, `createDrizzleAdapter`)
- `thulir` CLI (`npx thulir --help`): `run` (`--dry-run`), `validate`, `inspect`

See the full documentation and 5 live examples (Node SQLite, Cloudflare D1, D1 + Durable Object SQLite, Hyperdrive Postgres, Neon Serverless Postgres) in the repository `docs/` and `examples/` directories.
