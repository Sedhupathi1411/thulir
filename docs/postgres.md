# Serverless PostgreSQL on Cloudflare Workers

Thulir supports all PostgreSQL column types (`uuid`, `serial`, `pgEnum`, `jsonb`, `numeric`, `timestamptz`, `varchar`), Postgres `ON CONFLICT (...) DO UPDATE SET excluded."..."` upserts, stateless `skipExisting` hydration, and transactional `withTestPlan` rollbacks.

Two production-ready Cloudflare Worker + Docker Compose Postgres examples are included in the repo.

---

## Option A: Cloudflare Hyperdrive + `postgres.js`

See full working example: [`examples/cloudflare-postgres-hyperdrive`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/cloudflare-postgres-hyperdrive)

Best when connecting Cloudflare Workers to any standard PostgreSQL server (RDS, Cloud SQL, Supabase, Crunchy, self-hosted, or Docker Postgres).

### Key Settings

- Enable `"compatibility_flags": ["nodejs_compat"]` in `wrangler.jsonc`.
- Configure a `hyperdrive` binding with `localConnectionString` pointing at your local Docker Postgres container.
- Pass `{ prepare: false }` to `postgres(...)` when going through Hyperdrive or PgBouncer:

```ts
// src/db/index.ts
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export function createPgDb(connectionString: string) {
  const sql = postgres(connectionString, { prepare: false, max: 5 });
  return {
    db: drizzle(sql, { schema }),
    close: () => sql.end({ timeout: 5 }),
  };
}
```

### Local Docker Workflow

```bash
cd examples/cloudflare-postgres-hyperdrive
pnpm db:up          # starts postgres:17-alpine + applies drizzle/0000_init.sql
pnpm seed:local     # runs `thulir run local-dev`
pnpm dev            # starts wrangler dev with Hyperdrive localConnectionString
```

Supports full interactive `db.transaction()` and `withTestPlan` rollbacks out of the box.

---

## Option B: Neon Serverless (`@neondatabase/serverless`)

See full working example: [`examples/cloudflare-postgres-neon`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/cloudflare-postgres-neon)

Neon offers two Drizzle drivers — Thulir handles both seamlessly:

1. **HTTP Driver (`drizzle-orm/neon-http`)**:
   - Stateless single-request queries ideal for Worker HTTP handlers.
   - Does not support interactive SQL transactions — Thulir detects `NeonHttpSession` automatically and runs seeding batches cleanly without `BEGIN`.
2. **WebSocket Pool Driver (`drizzle-orm/neon-serverless`)**:
   - Supports full interactive PostgreSQL transactions — use this driver with `withTestPlan` for automatic rollback isolation in tests.

```ts
// src/db/index.ts
import { neon, Pool } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNeonPool } from 'drizzle-orm/neon-serverless';
import * as schema from './schema';

// Stateless HTTP driver (Workers request handlers & seeding)
export const createNeonHttpDb = (url: string) => drizzleNeonHttp({ client: neon(url), schema });

// WebSocket Pool driver (interactive transactions & withTestPlan rollbacks)
export const createNeonPoolDb = (url: string) => {
  const pool = new Pool({ connectionString: url });
  return {
    db: drizzleNeonPool({ client: pool, schema }),
    close: () => pool.end(),
  };
};
```

### Local Docker Workflow (`postgres:17-alpine` + `ghcr.io/neondatabase/wsproxy`)

The example's `docker-compose.yml` pairs Postgres 17 with Neon's official `wsproxy` container so you can run `@neondatabase/serverless` WebSocket Pool seeding and `withTestPlan` tests 100% locally:

```bash
cd examples/cloudflare-postgres-neon
pnpm db:up
NEON_DATABASE_URL=postgres://postgres:postgres@postgres:5432/thulir_neon \
  NEON_LOCAL_PROXY=true \
  pnpm --dir ../.. test examples/cloudflare-postgres-neon
```
