# Getting Started

Thulir grows progressively with your codebase: start in one file with zero factories on Day 1, and split into modular `datasets/`, `factories/`, and `scenarios/` only when your domain rules need them.

---

## Installation

```bash
pnpm add -D thulir
```

Requires Node.js >= 20 (or Bun / Deno / Cloudflare Workers) and `drizzle-orm >= 0.30.0`.

---

## Day 1: Single File, Zero Factories

You do not need to write a factory for every table. Pass raw Drizzle tables directly into `plan.add` / `plan.addMany` — Thulir inspects your Drizzle schema (column types, enums, max lengths, nullability, defaults, PKs, FKs, and unique constraints) and applies coherent row-level heuristics automatically.

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

export const thulir = createThulir({
  schema,
  // Fixed UTC reference date keeps timestamps deterministic across days and machines
  referenceDate: '2025-01-01T00:00:00.000Z',
});

export const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  plan.add(schema.users, { orgId: acme, email: 'admin@acme.com', role: 'admin' });
  plan.addMany(schema.users, 10, { orgId: acme });
});

export { db };
```

Run it via the CLI or directly in code:

```bash
npx thulir inspect
npx thulir validate
npx thulir dry-run local-dev --show-samples
npx thulir run local-dev --mode reset
```

---

## Day 60: Modular Layout

When your app grows to 20+ tables, split only the tables that need custom rules or traits:

```text
src/seed/
├── index.ts              # createThulir({ schema, referenceDate, datasets, matchers, factories, dbLimits })
├── data/                 # Optional real lookup arrays / JSON (countries.ts, locations.json)
├── datasets/             # Optional column-bound correlated datasets (defineDataset)
│   └── geo.ts
├── factories/            # Optional — only tables with custom rules, traits, or matchBy
│   ├── users.ts
│   └── tasks.ts
└── scenarios/            # Parameterized & named scenarios
    ├── app.ts            # Shared parameterized story
    ├── local-dev.ts      # appScenario.with({ orgs: 2 }, { name: 'local-dev' })
    └── staging.ts        # appScenario.with({ orgs: 15 }, { name: 'staging' })
```

### Factory Auto-Discovery vs. Bundled Arrays

- **Node CLI (`thulir run` / `validate` / `inspect`)**: You can pass `factories: './factories'` to `createThulir(...)`. The Node CLI automatically discovers and registers every exported factory under `./factories` relative to `src/seed/index.ts`.
- **Cloudflare Workers / Edge Bundles (`workerd`)**: Pass an explicit array `factories: [userFactory, taskFactory]` so your bundle stays 100% free of `node:fs`.

---

## Next Steps

- Learn the 4-layer data resolution stack in [Data Engine](./data-engine.md).
- Explore nested `forEach`, M:N `connect`, and `withTestPlan` in [Plans & Scenarios](./plans-and-scenarios.md).
- Audit your schema's automatic inference coverage with `npx thulir inspect --low-only` ([CLI Reference](./cli.md)).
