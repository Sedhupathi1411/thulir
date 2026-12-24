# Getting Started

Get your first seed running in under 2 minutes — no factory files needed to start.

This guide works for any URL- or file-based Drizzle database — **Neon, Supabase, Turso, Postgres, or SQLite** — whether you're building with Next.js, Hono, SvelteKit, Astro, or plain Node.js, Bun, or Deno.

---

## Set Up with AI

Using Cursor, Claude Code, Antigravity, or Copilot? Paste this prompt to let your assistant wire up Thulir for your schema (works for URL-based databases and Cloudflare D1):

```text
Set up Thulir (`thulir`) for deterministic database seeding in this Drizzle ORM project.
Read the docs at https://thulir-docs.pages.dev/llms-full.txt first, then:
1. Install `thulir` as a dev dependency using this repo's package manager.
2. Run `npx thulir inspect` right away (zero-config via `drizzle.config.ts`, or `--schema <path>`) to audit the existing Drizzle schema, and check the DB setup (if this project uses Cloudflare D1, set `dbLimits: { maxParams: 100 }` and create `scripts/seed.ts` with Wrangler's `getPlatformProxy()`).
3. Create `src/seed.ts` with a `local-dev` scenario covering our core tables and foreign keys, with a fixed `referenceDate`.
4. Run `npx thulir inspect --low-only` and `npx thulir validate`, adding factories or matchers only for columns that need custom rules.
5. Preview the plan without writing to the database and show me the summary.
```

Or set it up manually in 3 steps below.

::: tip Using Cloudflare D1 or Durable Object SQLite?
For manual setup with Worker bindings (`env.DB` / `ctx.storage`) instead of a connection URL, jump to the [Cloudflare D1 & DO SQLite Guide](./cloudflare-d1.md).
:::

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

Requires Node.js 22.18 or newer (or Bun / Deno / Cloudflare Workers) and `drizzle-orm` 0.36.4 or newer. The Drizzle 1.0 release candidate also works. MySQL is not supported yet.

::: tip Preview your schema before writing any seed code
Right after installing, you can run `npx thulir inspect` (or `npx thulir inspect --schema ./src/db/schema.ts`) to see how Thulir maps every column from your `drizzle.config.ts` — before creating `src/seed.ts`.
:::

---

## Step 2: Create `src/seed.ts`

Pass your Drizzle schema directly into `createThulir` and describe the rows you want. Thulir reads your column types, enums, max lengths, foreign keys, and unique constraints to fill names, emails, slugs, and dates automatically.

Point the two imports at your own `db` and schema files, and use your own tables and columns in place of `organizations`, `users`, `orgId` and `role`.

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

export const thulir = createThulir({
  schema,
  // Fixed UTC date keeps generated timestamps identical across days and machines
  referenceDate: '2025-01-01T00:00:00.000Z',
});

export const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  plan.add(schema.users, { orgId: acme, email: 'admin@acme.com', role: 'admin' });
  plan.addMany(schema.users, 10, { orgId: acme });
});

// Export `db` so the CLI can run scenarios directly
export { db };
```

---

## Step 3: Preview and Run

The tables must already exist in your database. If they do not yet, create them with your migrations or `npx drizzle-kit push`.

```bash
# See which columns get realistic data automatically vs. generic placeholders
npx thulir inspect

# Check your seed plan for errors before touching the database
npx thulir validate

# Preview planned row counts and sample rows without writing to the database
npx thulir run local-dev --dry-run --show-samples

# Clear existing rows and seed the local-dev scenario
npx thulir run local-dev --mode reset
```

::: details Run directly from TypeScript (no CLI needed)

```ts
// scripts/seed.ts
import { db, localDev, thulir } from '../src/seed';

await thulir.runScenario(db, localDev, { mode: 'reset' });
```

:::

---

## Growing Your Seed Setup

Start in one file. When your schema grows, you can optionally split into `src/seed/factories/`, `src/seed/datasets/`, and `src/seed/scenarios/` — only creating factories for tables that need custom rules or traits:

- **Node CLI**: pass `factories: './factories'` in `createThulir` to auto-discover factory files.
- **Bundled Workers / Edge**: pass an explicit array `factories: [userFactory, taskFactory]`.

---

## Next Steps

- Follow a [tutorial](./tutorials/index.md) that builds a small app from an empty folder.
- Build nested relations, many-to-many joins, and auto-rollback tests in [Plans, Scenarios & Tests](./plans-and-scenarios.md).
- Add custom rules, traits, matchers, and real datasets in [Factories, Matchers & Datasets](./customizing-data.md).
- See all CLI flags and safety guards in [CLI Reference](./cli.md).
