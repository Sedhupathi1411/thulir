# Determinism, Git Branching & Staging Sync

Thulir guarantees **local == staging parity** and **zero-conflict git merges** without committing generated seed lockfiles.

---

## Hierarchical Deterministic (HD) Seed Derivation

Instead of a single global `faker.seed(n)` stream (where inserting one column or table shifts every subsequent row in the database), every cell in Thulir derives its own isolated 32-bit seed using a pure-JS 64-bit FNV-1a + SplitMix64 hash:

```text
cellSeed    = hash("cell",    rootSeed, tableSalt, colSalt, rowPath, table, column)
countSeed   = hash("count",   rootSeed, group, parentPath, childTable)
connectSeed = hash("connect", rootSeed, group, leftRowPath, joinTable)
datasetSeed = hash("dataset", rootSeed, tableSalt, rowPath, table, datasetName)
```

Because each seed is independent:

- Adding a column on Branch A and another column on Branch B never mutates existing columns.
- Adding a new table or `plan.group('branch-b', ...)` cohort, in any order, never changes the generated values of existing rows.
- Merging Branch A and Branch B keeps every existing row and adds the new rows of both branches.

The exception is a link you left for Thulir to choose. When a branch adds parent rows, a few existing children move to them.

### When you add parent rows

`plan.pickFrom`, `plan.connect` and the [links Thulir chooses](./plans-and-scenarios.md#links-you-leave-out) pick rows by their identity, not by their position in the list. Growing a batch from 10 to 11 users moves about 1 in 11 existing links, and only to the new user. Everything else stays where it was. Removing a user only moves the links that pointed to them.

A generated `createdAt` is never earlier than the parent's, so a child that moves to a younger parent can get a later date. Set the link yourself, or create children inside `plan.forEach`, when it must never move.

---

## Stable Addressing: Auto-Anchoring & `plan.group()`

1. **Auto-anchored records**: Single-row `plan.add` / `plan.upsert` calls with a literal `matchBy`, `UNIQUE`, or `primaryKey` override automatically anchor their `rowPath` to that literal (e.g. `organizations[slug=acme]`, `users[email=admin@acme.com]`).
2. **Named groups (`plan.group`)**: When a **scenario** (`defineScenario`) declares two or more unanchored cohorts targeting the same table in the same scope, wrap them in `plan.group('name', () => ...)`.
   - In scenarios (`isScenario: true`), ungrouped same-table sibling cohorts trigger `UNGROUPED_SIBLING_COHORTS` at validation time so git merges stay collision-free.
   - In tests (`createPlan` / `withTestPlan`, `isScenario: false`), ungrouped sibling calls are automatically disambiguated sequentially so tests stay concise.
   - Reusing the same group name twice in the same scope fails validation with `DUPLICATE_GROUP`.

---

## Fixed Reference Date (`referenceDate` / `ctx.now`)

Wall-clock `new Date()` breaks determinism across days and CI runs. Configure a fixed UTC `referenceDate` once (defaults to `2025-01-01T00:00:00.000Z`):

```ts
// src/seed/index.ts
export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
});
```

Thulir sets `faker.setDefaultRefDate(referenceDate)` on every isolated cell Faker and passes `ctx.now` to every generator so date columns stay identical across machines and calendar days.

---

## Selective Seed Rotation

Rotate generated values intentionally at any granularity without touching other data:

- **Scenario**: `defineScenario('app', { seed: 'v2' }, ...)` or `scenario.with(params, { seed: 'v2' })`
- **Factory (table)**: `defineFactory(orders, { seed: 2, columns: { ... } })`
- **Single column**: `columns: { bio: { seed: 2, generate: ({ faker }) => faker.person.bio() } }`
- **Dataset**: `defineDataset({ name: 'org-geo', seed: 2, ... })`

---

## Seed Modes & Stateless Staging Sync (`mode: 'skipExisting'`)

Setting up a shared database? Follow [Seeding a Shared Staging Database](./staging.md). This section explains how the modes work.

| Mode             | Behavior                                                                                                                                                                | Best For                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `'reset'`        | Clears tables in reverse topo order (nulling nullable cycle FKs first), then seeds cleanly                                                                              | Local development, ephemeral preview DBs |
| `'skipExisting'` | Inserts with `ON CONFLICT DO NOTHING`, hydrates skipped rows via `adapter.findExisting`, and links child FKs to the hydrated DB rows without overwriting existing edits | Long-lived staging / shared QA databases |
| `'append'`       | Inserts new rows without clearing existing data                                                                                                                         | Additive load generation                 |

After a reset, `serial`, identity and `AUTOINCREMENT` ids start again from their first value, so ids and links are the same every time. On Postgres this needs a database user that owns the tables; for other users, ids keep counting up.

`'reset'` clears every table in the schema and checks which database it is about to clear first — see [Which Database Will This Clear?](./cli.md#which-database-will-this-clear).

If a reset fails, Postgres, libSQL, `better-sqlite3` and `bun:sqlite` roll back to the previous data. D1, Durable Objects and Neon HTTP have no interactive transactions, so a failed reset there can leave tables empty or partly seeded. Thulir's error says so; fix the cause and run it again.

### How `skipExisting` Hydration Works

When a row already exists in staging (even if someone manually edited its `name` or created it with a custom UUID PK!), `skipExisting` looks it up in priority order:

1. `factory.matchBy` natural key(s) (e.g. `users.email`), which need no unique constraint in the database
2. Single-column `UNIQUE` constraints (e.g. `organizations.slug`)
3. Composite `UNIQUE` constraints
4. Primary key column(s)

Thulir can only recognise a row it can identify. A table with nothing but an auto-increment id gets the same rows **again** on every run, and `thulir run` names those tables when it finishes. Give such a table a unique column, or set `matchBy` in its factory:

```typescript
export const activityFactory = defineFactory(activityLogs, {
  matchBy: activityLogs.eventKey,
});
```

Child rows (e.g. new `orders` or `org_memberships`) automatically receive the hydrated staging row's real PK, and `SeedSummary` reports exact `inserted`, `upserted`, and `skipped` counts per table.
