# Cloudflare Workers + D1 + Drizzle Example

Minimal Cloudflare Workers + Hono + D1 (`drizzle-orm/d1`) starter using Thulir.

## Highlights

- `dbLimits: { maxParams: 100 }` respects Cloudflare D1's 100 bound SQL parameter limit per statement.
- Explicit `factories: [userFactory, taskFactory]` runs natively inside `workerd` with zero `node:fs` dependencies.
- Automatic `SQLiteD1Session` detection avoids SQL `BEGIN TRANSACTION` errors on D1.
- Local D1 seeding via Wrangler's `getPlatformProxy()` (`scripts/seed-local.ts`) and in-Worker seeding (`POST /admin/seed`).

## Local Usage

```bash
pnpm db:migrate:local
pnpm seed:local
pnpm dev
```
