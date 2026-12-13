# Cloudflare Workers + D1 Seeding Recipe

`@thulir/core` and `@thulir/drizzle` compile with zero Node.js built-ins (`"types": []`), so they run identically in Node.js scripts, Vitest, and Cloudflare Workers (`workerd`).

---

## Key D1 Requirements

1. **Set `dbLimits: { maxParams: 100 }`**: Cloudflare D1 enforces a maximum of **100 bound SQL parameters per statement**. Configuring `dbLimits.maxParams` tells Thulir's Drizzle adapter to automatically chunk multi-row `INSERT` / `UPSERT` batches within D1's limit.
2. **Pass explicit `factories: [...]` in bundled Worker code**: Directory auto-discovery (`factories: './factories'`) is a Node CLI feature. In bundled Workers/tests, pass your factory array directly (`factories: [userFactory, taskFactory]`).
3. **Set a fixed `referenceDate`**: Ensures deterministic timestamps across local Miniflare/Wrangler D1 and remote staging D1.

---

## 1. Define Your Thulir Instance (`src/seed/index.ts`)

```ts
import { createThulir } from 'thulir/drizzle';
import * as schema from '../db/schema';
import { orgGeoDataset } from './datasets/geo';
import { taskFactory } from './factories/tasks';
import { userFactory } from './factories/users';

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  datasets: [orgGeoDataset],
  // Explicit array works in both Node scripts and Cloudflare workerd bundles
  factories: [userFactory, taskFactory],
  dbLimits: {
    maxParams: 100,
  },
});

export const { defineScenario, createPlan, runScenario, inspect } = thulir;
```

---

## 2. Local D1 Seeding via Wrangler `getPlatformProxy()`

Use Wrangler's `getPlatformProxy()` from a Node script (`scripts/seed-d1.ts`) to seed your local D1 database (backed by Miniflare) with the exact same Drizzle D1 driver your Worker uses:

```ts
import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../src/db/schema';
import { runScenario } from '../src/seed';
import { localDevScenario } from '../src/seed/scenarios/local-dev';

const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  configPath: './wrangler.jsonc',
  persist: true,
});

try {
  const db = drizzle(env.DB, { schema });
  const result = await runScenario(db, localDevScenario, {
    mode: 'reset',
  });
  console.log(`Seeded ${result.summary.totalRows} rows into local D1.`);
} finally {
  await dispose();
}
```

Run it after applying migrations:

```bash
wrangler d1 migrations apply DB --local
npx tsx scripts/seed-d1.ts
```

---

## 3. Staging / Preview D1 Seeding (`mode: 'skipExisting'`)

For long-lived staging or preview D1 databases where QA/team members edit records manually, run with `mode: 'skipExisting'` so pre-existing rows are hydrated without overwriting human edits:

```ts
await runScenario(db, stagingScenario, {
  mode: 'skipExisting',
});
```

> **Note on D1 Transactions**: D1 does not support interactive multi-statement SQL transactions inside `db.transaction()`. Thulir's Drizzle adapter gracefully executes batches sequentially when `db.transaction` is unavailable or unsupported, while still respecting `dbLimits.maxParams` chunking and topological FK order.
