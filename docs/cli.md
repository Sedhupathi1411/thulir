# CLI Reference (`thulir`)

The `thulir` CLI runs in Node.js (22.18 or newer) and auto-discovers your seed entry, `./factories`, `./scenarios`, and Drizzle `db` export.

---

## Commands

### `thulir run <scenario>`

Executes a named scenario against your configured database.

```bash
# Preview planned row counts and sample data without writing to the database
npx thulir run local-dev --dry-run --show-samples

# Clear every table in the schema, then seed local-dev
npx thulir run local-dev --mode reset

# Reset a remote staging database by naming it
npx thulir run staging --mode reset --target ep-staging-123.neon.tech/app

# Seed staging idempotently without overwriting existing edits
npx thulir run staging --mode skipExisting

# Override root seed and print sample rows per table
npx thulir run local-dev --mode reset --seed v2 --show-samples
```

Options:

- `--mode <mode>` — `reset` | `skipExisting` | `append`. Required unless you pass `--dry-run`
- `--target <address>` — The database `reset` may clear (see [below](#which-database-will-this-clear))
- `--seed <value>` — Override the scenario's root seed
- `--dry-run` — Build every row in memory without writing to the database (no live DB needed). Fails if the database would certainly reject a row: a repeated value in a unique column, or `null` in a required one
- `--show-samples` — Print up to 3 sample rows per table
- `--allow-prod` — Write even if the target looks like production
- `--cwd <path>` — Project directory (defaults to `process.cwd()`)

Unknown flags and invalid values are errors, never ignored.

When rows need a parent your scenario does not mention, Thulir adds as few as possible and says so:

```text
Seeded "dev" (seed: v1): 72 rows written.
  products       1 added
  order_items   40 added
  ...
Added because other rows need them, though your scenario does not mention them:
  products: 1 row, shared by 40 order_items
For more variety, add these tables yourself with plan.addMany().
```

---

### `thulir list`

Lists the scenarios you can run.

---

### `thulir validate [scenario]`

Pre-DB static + in-memory check (ideal for CI pull request checks):

1. Validates the requested scenario (or all discovered scenarios): catches `UNKNOWN_TABLE`, `UNKNOWN_COLUMN`, `DUPLICATE_GROUP`, `UNGROUPED_SIBLING_COHORTS`, `INVALID_FK_REF`, `AMBIGUOUS_SCOPED_FK`, `INVALID_CONNECT`, and warns on `SCHEMA_CYCLE`.
2. Builds each scenario's rows in memory, as `--dry-run` does, to catch `DUPLICATE_VALUE` and `NULL_IN_REQUIRED_COLUMN`.
3. Runs a **1-row-per-table in-memory resolution pass** across your entire schema, factories, matchers, and datasets to catch `CellCycleError` or broken generators before touching any database.

```bash
# Validate all discovered scenarios + run pre-DB cycle check
npx thulir validate

# Validate only the staging scenario
npx thulir validate staging
```

---

### `thulir inspect`

Shows how every column in your schema will be generated — distinguishing columns that get **realistic values automatically** (via a factory, matcher, dataset, FK, enum, literal SQL default, or built-in heuristic like `email`/`slug`/`stripeCustomerId`) from domain-specific columns (like `gstin` or `taxCode`) that fall back to **generic placeholder values** (`low` confidence).

Works **zero-config** even before you create a seed entry file: if no Thulir seed entry exists yet, `thulir inspect` reads your `drizzle.config.ts` (`schema` field) automatically, or you can point directly at a schema file or folder with `--schema <path>`.

```text
TABLE          COLUMN  SOURCE        CONFIDENCE  REASON
-------------  ------  ------------  ----------  ------------------------
organizations  slug    heuristic     high        derived from row.name
organizations  city    dataset       high        dataset "org-geo" (city)
organizations  gstin   sql_fallback  low         generic string fallback
users          email   heuristic     high        derived from row.firstName + row.lastName

Summary: 3/4 high confidence, 1 low confidence.
```

```bash
# Print full column report across all tables (reads seed entry or drizzle.config.ts)
npx thulir inspect

# Inspect a schema directly without drizzle.config.ts or a seed file
npx thulir inspect --schema ./src/db/schema.ts

# Show only columns falling back to generic placeholders
npx thulir inspect --low-only

# Machine-readable JSON output (full or fallback-only)
npx thulir inspect --json
npx thulir inspect --low-only --json
```

Use `--low-only` to spot the handful of domain-specific columns worth adding a matcher or factory rule for, without writing factories for your whole schema.

---

## Workspace Auto-Discovery & TypeScript Support

The CLI searches for your Thulir seed entry in order:
`src/seed/index.ts`, `src/seed.ts`, `seed/index.ts`, `seed.ts`, `drizzle/seed.ts`, `lib/db/seed.ts`, `src/lib/db/seed.ts`, `src/db/seed.ts`, `db/seed.ts` (and `.mts`/`.js`/`.mjs` variants).

Pre-existing non-Thulir `seed.ts` scripts (files that do not import `thulir` or call `createThulir`) are safely skipped and never executed.

From that entry it:

1. Loads the exported `createThulir(...)` instance.
2. If `factories: './factories'` is configured, discovers and registers all exported factories in that folder (ignoring `*.test.*`, `*.spec.*`, `*.d.ts`, and `_`-prefixed helpers).
3. Collects all exported `ScenarioDefinition`s from the seed entry and any sibling `scenarios/` directory.
4. Resolves the exported Drizzle `db` instance from the seed entry or standard paths (`./drizzle.ts`, `./index.ts`, `../db/index.ts`, `../db/drizzle.ts`, `src/db/index.ts`, `src/db/drizzle.ts`, `lib/db/drizzle.ts`, `lib/db/index.ts`, `db/index.ts`).

The CLI registers lightweight Node ESM hooks so modern TypeScript projects load cleanly out of the box:

- `"moduleResolution": "Bundler"` extensionless relative `.ts` imports and TypeScript `.js`-to-`.ts` imports
- `tsconfig.json` `paths` aliases (such as `@/*`)
- TypeScript syntax unsupported by Node's strip-only mode (such as `enum` and `namespace`), compiled with your project's own `typescript` (up to version 6) or `esbuild`, which `drizzle-kit` 0.x includes. With neither, install `esbuild` as a dev dependency
- Clean process exit after `thulir run` even when pooled drivers (`postgres.js`, `pg`) hold open sockets

---

## Environment Variables

If your framework normally loads your `.env` files, Thulir does the same. It reads these, the first one winning:

1. `.env.development.local`
2. `.env.local`
3. `.env.development`
4. `.env`

`development` is replaced by `NODE_ENV` when that is set. Variables that already exist are never replaced, so `DATABASE_URL=... npx thulir run dev` works as you expect.

**If your code loads its own files**, with `dotenv`, `@next/env` or `process.loadEnvFile()`, Thulir stays out of the way and those files alone count.

`thulir run` prints the files it used, next to the database it writes to. When something fails to load, set `THULIR_DEBUG=1` to see the full stack trace.

---

## Which Database Will This Clear?

`--mode reset` clears **every table in your schema**, not only the ones the scenario uses. Before doing so, the CLI prints the database and the tables, then decides:

| Database                                              | What `reset` does                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Local (loopback host, SQLite file, in-memory, PGlite) | Runs                                                                                       |
| Remote, listed in `targets.resettable`                | Runs                                                                                       |
| Remote, not listed                                    | Asks you to type its address. Without a terminal (CI), requires `--target <host/database>` |
| `--target` does not match the connected database      | Refuses                                                                                    |
| Listed in `targets.protected`                         | Always refuses. No flag overrides it                                                       |

List your staging databases once so nobody gets used to bypassing the check:

```ts
export const thulir = createThulir({
  schema,
  targets: {
    // A host alone covers every database on it
    resettable: ['ep-staging-123.eu-central-1.aws.neon.tech/app'],
    protected: ['ep-prod-456.eu-central-1.aws.neon.tech'],
  },
});
```

The same rules apply when you call `thulir.runScenario(db, scenario, { mode: 'reset' })` or `plan.push({ mode: 'reset' })` yourself. Pass `target` there instead of `--target`. `withTestPlan` is exempt because it always rolls back.

### Drivers that hide their address

Cloudflare D1, Durable Objects, Neon HTTP, remote Turso and the proxy drivers do not reveal which database they are connected to. Thulir cannot verify these, so you must say which one it is, for example `target: 'local'` or `target: 'my-app-staging'`. That name is checked against `targets.protected`.

::: warning What this cannot detect

- An SSH tunnel or local proxy to a remote database looks local.
- A Turso embedded replica (`file:` URL with `syncUrl`) looks local, but its writes go to the remote primary.

Do not use `reset` through these unless you are sure where they lead.
:::

### Signs of production

In every mode, `thulir run` refuses unless you pass `--allow-prod` when:

- `NODE_ENV`, `APP_ENV`, `ENVIRONMENT`, `VERCEL_ENV` or `RAILWAY_ENVIRONMENT` is a production value, or `CF_PAGES_BRANCH` is `main`/`master`.
- The connected host or database name contains `prod`, `production`, `live` or `prd`. For drivers that hide their address, `DATABASE_URL` and similar variables are checked instead.

This runs after your app has loaded, so values from your `.env` files count.
