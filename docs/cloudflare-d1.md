# Cloudflare Workers: D1 & Durable Object SQLite

`@thulir/core` and `@thulir/drizzle` compile with `"types": []` and zero Node.js built-ins, so they run natively inside Cloudflare Workers (`workerd`) alongside both **D1** and **Durable Object SQLite**.

---

## Key Edge Requirements

1. **Set `dbLimits: { maxParams: 100 }`**: Cloudflare D1 enforces a maximum of **100 bound SQL parameters per statement**. Thulir's Drizzle adapter automatically chunks multi-row `INSERT` / `UPSERT` batches to stay within this limit.
2. **Pass explicit `factories: [...]` in Worker code**: Directory auto-discovery (`factories: './factories'`) is a Node CLI feature. In bundled Workers, pass your factory array directly (`factories: [userFactory, taskFactory]`).
3. **Automatic non-transactional / sync-tx session handling**: Thulir inspects Drizzle's internal session kind and automatically handles both:
   - **`SQLiteD1Session` (`drizzle-orm/d1`)** — avoids SQL `BEGIN TRANSACTION` statements that D1 rejects.
   - **`SQLiteDOSession` (`drizzle-orm/durable-sqlite`)** — avoids passing `async` callbacks into Durable Objects' synchronous `storage.transactionSync()`.

---

## Pattern 1: Cloudflare D1 Only

See full working example: [`examples/cloudflare-d1`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/cloudflare-d1)

### Configure Thulir (`src/seed/index.ts`)

```ts
// src/seed/index.ts
import { createThulir } from 'thulir/drizzle';
import * as schema from '../db/schema';
import { taskFactory, userFactory } from './factories';

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [userFactory, taskFactory],
  dbLimits: { maxParams: 100 },
});
```

### Local Seeding with Wrangler `getPlatformProxy()` (`scripts/seed-local.ts`)

```ts
// scripts/seed-local.ts
import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../src/db/schema';
import { runScenario } from '../src/seed';
import { localDevScenario } from '../src/seed/scenario';

const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  configPath: './wrangler.jsonc',
  persist: true,
});

try {
  const db = drizzle(env.DB, { schema });
  const result = await runScenario(db, localDevScenario, { mode: 'reset' });
  console.log(`Seeded ${result.summary.totalRows} rows into local D1.`);
} finally {
  await dispose();
}
```

```bash
wrangler d1 migrations apply DB --local
node --experimental-strip-types scripts/seed-local.ts
```

For long-lived preview/staging D1 databases, pass `{ mode: 'skipExisting' }` to hydrate existing rows without overwriting manual edits.

---

## Pattern 2: Hybrid D1 + Durable Object SQLite

See full working example: [`examples/cloudflare-d1-do`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/cloudflare-d1-do)

A common Cloudflare SaaS architecture stores global tenant directory tables (`organizations`, `users`) in **D1**, and tenant-isolated operational tables (`boards`, `cards`) inside a per-organization **SQLite-backed Durable Object** (`new_sqlite_classes` in `wrangler.jsonc`).

Seed each Durable Object deterministically using the tenant's `orgSlug` in the root seed so every tenant gets reproducible, distinct data:

```ts
// src/workspace-do.ts
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import * as doSchema from './db/do-schema';
import { doThulir, workspaceScenario } from './seed/do';

export class WorkspaceDO extends DurableObject<Env> {
  private readonly db;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema: doSchema });
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(doSchema.DO_SCHEMA_DDL);
    });
  }

  async seedWorkspace(orgSlug: string, mode: 'reset' | 'skipExisting' = 'reset') {
    const result = await doThulir.runScenario(this.db, workspaceScenario, {
      seed: `workspace:${orgSlug}`,
      mode,
    });
    return result.summary;
  }
}
```
