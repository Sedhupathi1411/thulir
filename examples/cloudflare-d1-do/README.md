# Cloudflare Workers + D1 + Durable Object SQLite Example

Hybrid multi-tenant Cloudflare architecture combining:

- **Cloudflare D1 (`drizzle-orm/d1`)** for global `organizations` & `users`.
- **Durable Object SQLite (`drizzle-orm/durable-sqlite`, `new_sqlite_classes`)** for per-organization `boards` & `cards` inside `WorkspaceDO`.

## Highlights

- Both D1 and DO SQLite are seeded natively inside `workerd` using Thulir.
- Each `WorkspaceDO` is routed via `env.WORKSPACE_DO.getByName(orgSlug)` and seeded with `seed: \`workspace:\${orgSlug}\`` for deterministic per-tenant isolation.
- Thulir's Drizzle adapter automatically detects `SQLiteDOSession` (avoiding async callbacks in `transactionSync`) and `SQLiteD1Session` (avoiding SQL `BEGIN`).

## Local Usage

```bash
pnpm db:migrate:local
pnpm dev
curl -X POST http://localhost:8787/admin/seed
curl http://localhost:8787/orgs/acme/boards
```
