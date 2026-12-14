# CLI Reference (`thulir`)

The `thulir` CLI runs in Node.js (`>= 20`) and auto-discovers your seed entry, `./factories`, `./scenarios`, and Drizzle `db` export.

---

## Commands

### `thulir run <scenario>`

Executes a named scenario against your configured database.

```bash
# Preview planned row counts and sample data without writing to the database
npx thulir run local-dev --dry-run --show-samples

# Clear tables and seed local-dev (default mode: reset)
npx thulir run local-dev

# Seed staging idempotently without overwriting existing edits
npx thulir run staging --mode skipExisting

# Override root seed and print sample rows per table
npx thulir run local-dev --seed v2 --show-samples
```

Options:

- `--mode <mode>` — `reset` (default) | `skipExisting` | `append`
- `--seed <value>` — Override the scenario's root seed
- `--dry-run` — Expand and resolve in memory without writing to the database (no live DB needed)
- `--show-samples` — Print up to 3 sample rows per table
- `--allow-prod` — Explicitly bypass the production target safety guard
- `--cwd <path>` — Project directory (defaults to `process.cwd()`)

---

### `thulir validate [scenario]`

Pre-DB static + in-memory check (ideal for CI pull request checks):

1. Validates the requested scenario (or all discovered scenarios) with `validatePlan`: catches `UNKNOWN_TABLE`, `DUPLICATE_GROUP`, `UNGROUPED_SIBLING_COHORTS`, `INVALID_FK_REF`, `AMBIGUOUS_SCOPED_FK`, `INVALID_CONNECT`, and warns on `SCHEMA_CYCLE`.
2. Runs a **1-row-per-table in-memory resolution pass** across your entire schema, factories, matchers, and datasets to catch `CellCycleError` or broken generators before touching any database.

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
- TypeScript syntax unsupported by Node's strip-only mode (such as `enum` and `namespace`), automatically transpiled via your workspace's `typescript` compiler
- Clean process exit after `thulir run` even when pooled drivers (`postgres.js`, `pg`, `mysql2`) hold open sockets

---

## Production Safety Guard

Before `thulir run` touches a database, `checkProductionTarget` inspects:

- Environment variables: `NODE_ENV`, `APP_ENV`, `ENVIRONMENT`, `VERCEL_ENV`, `RAILWAY_ENVIRONMENT`, `CF_PAGES_BRANCH` (`main`/`master`/`prod`).
- Connection URLs: `DATABASE_URL`, `POSTGRES_URL`, `MYSQL_URL`, `TURSO_DATABASE_URL`, `LIBSQL_URL`, `DB_URL` — flagging `prod`/`production`/`live`/`prd` tokens and unqualified managed cloud hosts (`.rds.amazonaws.com`, `.neon.tech`, `.supabase.co`, `.planetscale.com`, `.turso.io`, etc.) while allowing `localhost`, `127.0.0.1`, `:memory:`, and explicitly tagged `dev`/`staging`/`test`/`preview` URLs.

If production is detected, `thulir run` refuses with exit code `1` unless `--allow-prod` is explicitly passed.
