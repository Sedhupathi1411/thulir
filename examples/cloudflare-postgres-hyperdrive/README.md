# Cloudflare Workers + Hyperdrive + Postgres (Docker Compose) Example

Serverless Cloudflare Worker connecting to PostgreSQL via **Cloudflare Hyperdrive** and `drizzle-orm/postgres-js`, backed by Docker Compose Postgres 17 for local development.

## Highlights

- Uses `postgres(c.env.HYPERDRIVE.connectionString, { prepare: false })` inside Workers (`nodejs_compat`).
- `docker-compose.yml` starts Postgres 17 and automatically applies `drizzle/0000_init.sql`.
- Supports full PostgreSQL types (`uuid`, `serial`, `pgEnum`, `jsonb`, `numeric`, `timestamptz`), `withTestPlan` transaction rollbacks, and stateless `skipExisting` hydration.

## Local Usage

```bash
# 1. Start local Postgres 17 (auto-creates schema)
pnpm db:up

# 2. Seed via Thulir CLI
pnpm seed:local

# 3. Run live Postgres E2E tests
THULIR_PG_HYPERDRIVE_URL=postgres://postgres:postgres@127.0.0.1:5432/thulir_hyperdrive pnpm --dir ../.. test examples/cloudflare-postgres-hyperdrive

# 4. Run Worker locally with Wrangler Hyperdrive localConnectionString
pnpm dev
```
