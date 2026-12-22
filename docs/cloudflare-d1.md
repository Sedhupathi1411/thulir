# Cloudflare D1 & Durable Object SQLite

Seed your **Cloudflare D1** database locally with Wrangler (or directly inside a Worker) in 3 steps — no factories required to start.

Full working examples:

- D1 only: [`examples/cloudflare-d1`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/cloudflare-d1)
- D1 + Durable Object SQLite: [`examples/cloudflare-d1-do`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/cloudflare-d1-do)

---

## Step 1: Install

::: code-group

```bash [npm]
npm install -D thulir
```

```bash [pnpm]
pnpm add -D thulir
```

```bash [yarn]
yarn add -D thulir
```

```bash [bun]
bun add -d thulir
```

```bash [deno]
deno add -D npm:thulir
```

:::

---

## Step 2: Define Your Seed Scenario (`src/seed.ts`)

Set `dbLimits: { maxParams: 100 }` so Thulir automatically chunks batch inserts within D1's 100-parameter SQL limit.

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import * as schema from './db/schema';

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  // Cloudflare D1 allows at most 100 bound SQL parameters per statement
  dbLimits: { maxParams: 100 },
  // When you add factories later, pass them as an array (`factories: [userFactory]`)
  // instead of a folder path so your Worker bundle stays free of Node.js APIs
});

export const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  const admin = plan.add(schema.users, {
    orgId: acme,
    email: 'admin@acme.com',
    role: 'admin',
  });
  plan.addMany(schema.tasks, 3, { orgId: acme, assigneeId: admin });

  plan.group('generated-orgs', () => {
    const orgs = plan.addMany(schema.organizations, 3);
    plan.forEach(orgs, () => {
      const members = plan.addMany(schema.users, 4);
      plan.forEach(members, () => {
        plan.addMany(schema.tasks, 2);
      });
    });
  });
});
```

---

## Step 3: Seed Your Local D1 Database (`scripts/seed.ts`)

Use Wrangler's `getPlatformProxy()` to connect to your local Miniflare D1 database from a Node script:

```ts
// scripts/seed.ts
import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../src/db/schema';
import { localDev, thulir } from '../src/seed';

const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  configPath: './wrangler.jsonc',
  persist: true,
});

try {
  const db = drizzle(env.DB, { schema });
  // D1 does not reveal which database it is, so `reset` needs you to say it
  const result = await thulir.runScenario(db, localDev, { mode: 'reset', target: 'local' });
  console.log(`Seeded D1 (${result.summary.totalRows} rows).`);
} finally {
  await dispose();
}
```

Apply your D1 migrations and run the seed script:

```bash
# Apply local D1 migrations
npx wrangler d1 migrations apply DB --local

# Seed local D1 (Node 22.18+)
# On Node 22.6–22.17, add --experimental-strip-types
# On Node 20, run with: npx tsx scripts/seed.ts
node scripts/seed.ts
```

::: info Also seeding `dev` or `staging`?
If you also want to seed custom Wrangler environments like `dev` or `staging`, continue to the next section to extend `scripts/seed.ts` so the same file handles both local and remote environments.
:::

---

## Seeding Custom Environments (`dev` & `staging`)

Pass `environment` to `getPlatformProxy()` to target any custom environment defined in your `wrangler.jsonc`. On shared environments like `staging`, use `mode: 'skipExisting'` so re-seeding only adds missing rows and never wipes manual QA edits (see [Determinism & Staging Sync](./determinism-and-staging.md)).

To seed a **remote** staging D1 database directly from your terminal or CI (using `wrangler login` or `CLOUDFLARE_API_TOKEN`), mark that environment's D1 binding with `"remote": true` in `wrangler.jsonc`:

```jsonc
// wrangler.jsonc
{
  "env": {
    "staging": {
      "d1_databases": [
        {
          "binding": "DB",
          "database_name": "my-app-staging",
          "database_id": "<your-staging-d1-id>",
          // Allows getPlatformProxy() to connect to the remote staging D1
          "remote": true
        }
      ]
    }
  }
}
```

Update `scripts/seed.ts` to accept an optional environment argument (omitting it targets your local D1 as before):

```ts
// scripts/seed.ts
import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../src/db/schema';
import { localDev, thulir } from '../src/seed';

const envName = process.argv[2]; // undefined targets local D1
if (envName === 'production' || envName === 'prod') {
  throw new Error('Refusing to seed production.');
}

const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  configPath: './wrangler.jsonc',
  environment: envName,
  persist: true,
});

try {
  const db = drizzle(env.DB, { schema });
  // Preserve manual edits on staging; reset cleanly on local/dev
  const mode = envName === 'staging' ? 'skipExisting' : 'reset';
  const result = await thulir.runScenario(db, localDev, { mode, target: envName ?? 'local' });
  console.log(`Seeded ${envName ?? 'local'} D1 (${result.summary.totalRows} rows, mode: ${mode}).`);
} finally {
  await dispose();
}
```

```bash
# Apply migrations to your remote staging D1
npx wrangler d1 migrations apply DB --remote --env staging

# Seed local D1 (no argument)
node scripts/seed.ts

# Seed the staging environment (Node 22.18+)
# On Node 22.6–22.17, add --experimental-strip-types
node scripts/seed.ts staging
```

::: tip Using a different dataset size per environment
You can derive a larger `staging` preset from your scenario using `.with(...)` (for example, `appScenario.with({ orgs: 15 }, { name: 'staging' })`) — see [Plans, Scenarios & Tests](./plans-and-scenarios.md#presets-for-local-dev-vs-staging-with).
:::

---

## Durable Object SQLite (Per-Tenant Seeding)

If your app pairs D1 (for global tables like `organizations`) with SQLite-backed Durable Objects (`new_sqlite_classes` in `wrangler.jsonc`, using `drizzle-orm/durable-sqlite`), seed each tenant DO deterministically by passing its tenant ID/slug as the seed:

```ts
// src/tenant-do.ts
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import * as tenantSchema from './db/tenant-schema';
import { tenantScenario, tenantThulir } from './seed/tenant';

export class TenantDO extends DurableObject<Env> {
  private readonly db;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema: tenantSchema });
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(tenantSchema.TENANT_SCHEMA_DDL);
    });
  }

  async seedTenant(tenantSlug: string, mode: 'reset' | 'skipExisting' = 'skipExisting') {
    const result = await tenantThulir.runScenario(this.db, tenantScenario, {
      seed: `tenant:${tenantSlug}`,
      mode,
      target: `tenant:${tenantSlug}`,
    });
    return result.summary;
  }
}
```

::: details Seeding from inside a Worker route (preview / admin endpoints)
Because Thulir's core has no Node.js dependencies, you can also run scenarios directly inside a Worker — for example, in a preview or dev endpoint. The route can clear data, so keep it off unless an environment opts in (`wrangler dev --var SEED_TARGET:local`), and add authentication before exposing it:

```ts
// src/index.ts
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import * as schema from './db/schema';
import { localDev, thulir } from './seed';

const app = new Hono<{ Bindings: { DB: D1Database; SEED_TARGET?: string } }>();

app.post('/admin/seed', async (c) => {
  const target = c.env.SEED_TARGET;
  if (!target) return c.notFound();
  const db = drizzle(c.env.DB, { schema });
  const mode = c.req.query('mode') === 'reset' ? 'reset' : 'skipExisting';
  const result = await thulir.runScenario(db, localDev, { mode, target });
  return c.json({ summary: result.summary });
});

export default app;
```
:::

::: details How Thulir handles D1 & Durable Object transactions
Cloudflare D1 rejects SQL `BEGIN TRANSACTION` statements, and Durable Object SQLite's `transactionSync()` does not accept `async` callbacks. Thulir detects both Drizzle drivers automatically and executes batches sequentially with `dbLimits.maxParams` chunking. This means a failed `reset` cannot be rolled back on these drivers.
:::

---

## Next Steps

- Build nested relations, many-to-many joins, and auto-rollback tests in [Plans, Scenarios & Tests](./plans-and-scenarios.md).
- Add custom rules, traits, matchers, and real datasets in [Factories, Matchers & Datasets](./customizing-data.md).
- Learn how `mode: 'skipExisting'` preserves manual staging edits in [Determinism & Staging Sync](./determinism-and-staging.md).
- Use `npx thulir inspect` and `npx thulir validate` on your D1 schema in [CLI Reference](./cli.md).
