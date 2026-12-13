# Cloudflare Workers + Neon Serverless Postgres (Docker Compose) Example

Serverless Cloudflare Worker using **`@neondatabase/serverless`** (`drizzle-orm/neon-http` & `drizzle-orm/neon-serverless`) with a local Docker Compose stack (`postgres:17-alpine` + `ghcr.io/neondatabase/wsproxy`).

## Highlights

- **HTTP driver (`drizzle-orm/neon-http`)**: Used in Workers request handlers; Thulir automatically detects `NeonHttpSession` so seeding runs cleanly without unsupported interactive transactions.
- **WebSocket Pool driver (`drizzle-orm/neon-serverless`)**: Used for `withTestPlan` tests requiring full Postgres transaction rollbacks.
- **Local Docker Compose**: Pairs Postgres 17 with Neon's `wsproxy` so `@neondatabase/serverless` runs 100% locally without a cloud Neon account.

## Local Usage

```bash
# 1. Start local Postgres 17 + Neon wsproxy
pnpm db:up

# 2. Run live Neon serverless WebSocket Pool E2E tests (via Docker wsproxy -> Postgres 17)
NEON_DATABASE_URL=postgres://postgres:postgres@postgres:5432/thulir_neon NEON_LOCAL_PROXY=true \
  pnpm --dir ../.. test examples/cloudflare-postgres-neon

# 3. Run Worker locally
pnpm dev
```
