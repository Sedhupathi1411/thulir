# CLI Reference (`thulir`)

The `thulir` CLI runs in Node.js (`>= 20`) and auto-discovers your seed entry, `./factories`, `./scenarios`, and Drizzle `db` export.

---

## Commands

### `thulir run <scenario>`

Executes a named scenario against your configured database.

```bash
npx thulir run local-dev
npx thulir run staging --mode skipExisting
npx thulir run local-dev --seed v2 --show-samples
```

Options:

- `--mode <mode>` — `reset` (default) | `skipExisting` | `append`
- `--seed <value>` — Override the scenario's root seed
- `--show-samples` — Print up to 3 sample rows per table
- `--allow-prod` — Explicitly bypass the production target safety guard
- `--cwd <path>` — Project directory (defaults to `process.cwd()`)

---

### `thulir dry-run <scenario>`

Expands and resolves the entire scenario in memory without writing to any database (does not even require a live `db` connection).

```bash
npx thulir dry-run staging --show-samples
```

---

### `thulir validate [scenario]`

Pre-DB static + in-memory check (ideal for CI pull request checks):

1. Validates the requested scenario (or all discovered scenarios) with `validatePlan`: catches `UNKNOWN_TABLE`, `DUPLICATE_GROUP`, `UNGROUPED_SIBLING_COHORTS`, `INVALID_FK_REF`, `AMBIGUOUS_SCOPED_FK`, `INVALID_CONNECT`, and warns on `SCHEMA_CYCLE`.
2. Runs a **1-row-per-table in-memory resolution pass** across your entire schema, factories, matchers, and datasets to catch `CellCycleError` or broken generators before touching any database.

```bash
npx thulir validate
npx thulir validate staging
```

---

### `thulir inspect`

Audits every table and column using the exact same precedence as runtime (`factory` → `matcher` → `dataset` → `resolveBuiltinRule`), classifying each column as `high` or `low` confidence.

```bash
npx thulir inspect
npx thulir inspect --low-only
npx thulir inspect --json
npx thulir inspect --low-only --json
```

Use `--low-only` to immediately spot the handful of domain-specific columns (e.g. `gstin`, `taxCode`) that deserve a matcher or factory rule.

---

## Workspace Auto-Discovery

The CLI searches for your seed entry in order:
`src/seed/index.ts`, `src/seed.ts`, `seed/index.ts`, `seed.ts`, `drizzle/seed.ts` (and `.mts`/`.js`/`.mjs` variants).

From that entry it:

1. Loads the exported `createThulir(...)` instance.
2. If `factories: './factories'` is configured, discovers and registers all exported factories in that folder (ignoring `*.test.*`, `*.spec.*`, `*.d.ts`, and `_`-prefixed helpers).
3. Collects all exported `ScenarioDefinition`s from the seed entry and any sibling `scenarios/` directory.
4. Resolves the exported Drizzle `db` instance from the seed entry or sibling `../db/index.ts` / `src/db/index.ts`.

---

## Production Safety Guard

Before `thulir run` touches a database, `checkProductionTarget` inspects:

- Environment variables: `NODE_ENV`, `APP_ENV`, `ENVIRONMENT`, `VERCEL_ENV`, `RAILWAY_ENVIRONMENT`, `CF_PAGES_BRANCH` (`main`/`master`/`prod`).
- Connection URLs: `DATABASE_URL`, `POSTGRES_URL`, `MYSQL_URL`, `TURSO_DATABASE_URL`, `LIBSQL_URL`, `DB_URL` — flagging `prod`/`production`/`live`/`prd` tokens and unqualified managed cloud hosts (`.rds.amazonaws.com`, `.neon.tech`, `.supabase.co`, `.planetscale.com`, `.turso.io`, etc.) while allowing `localhost`, `127.0.0.1`, `:memory:`, and explicitly tagged `dev`/`staging`/`test`/`preview` URLs.

If production is detected, `thulir run` refuses with exit code `1` unless `--allow-prod` is explicitly passed.
