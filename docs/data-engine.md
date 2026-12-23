# Under the Hood: Data Engine & Cell DAG

This guide explains how Thulir resolves values in memory, enforces precedence, detects cycles, and bridges sync Proxies with async generators. For day-to-day usage of factories, matchers, and datasets, see [Factories, Matchers & Datasets](./customizing-data.md).

---

## 1. Resolution Precedence

For every cell `(table, column)`, Thulir resolves its generator in exact, predictable precedence order:

1. **Explicit override** — `plan.add(users, { email: 'admin@acme.com' })`
2. **Active Factory & Trait rules** — `defineFactory` and `.traits.*` (rightmost trait wins)
3. **Project-wide `matchers`** — first matching string, `RegExp`, or `(column, table) => boolean` predicate
4. **Column-bound `datasets`** — matched via table-scoped predicates from `defineDataset`
5. **Mostly the column's own default** — `text().default('member')` gives `member` in about 7 of 10 rows
6. **Built-in coherent row-level heuristics → SQL type fallback**

Static `thulir inspect` runs the exact same precedence logic so your audit output never drifts from runtime generation.

---

## 2. Built-In Coherent Row Heuristics

When no override, factory, matcher, or dataset claims a column, `resolveBuiltinRule` inspects schema constraints, table context, and sibling columns together. Foreign keys are chosen earlier, while the plan is expanded: see [Links You Leave Out](./plans-and-scenarios.md#links-you-leave-out).

- **Schema constraints & SQL types**: Extracts SQL `CHECK (col IN (...))` enums alongside native Postgres/SQLite enums, formats Postgres string-mode `decimal`/`numeric` values to scale, handles Postgres `.array()` columns (`enum[]`, `uuid[]`, `*_tokens`, `*_urls`, `*_emails`, `tags`/`scopes`/`permissions`), and wires composite foreign keys coherently.
- **Column defaults**: A column with a fixed `.default(...)` gets it in about 70% of rows, and booleans in about 85%. The other rows get another enum value, a common word for the column (`role`, `status`, `plan`) or a generated number. When Thulir cannot tell which other values your app accepts, as with `currency: text().default('USD')` or a `status` whose default is not a common word, every row gets the default. Defaults of `''` and `0` are ignored, because they usually mean "not filled in yet", and so are defaults on columns of a unique key.
- **Table-aware `name`**: `organizations`/`teams` → `company.name()`, `users`/`members` → `person.fullName()`, `products`/`items` → `commerce.productName()`, `projects`/`events`/`workshops`/`tasks`/`tickets`/`rooms` → project/event titles, plus country/state/city tables.
- **Identity, Auth, SaaS & Billing**: `(firstName, lastName)` → `fullName`, `email`, `username`; `(name | title)` → `slug`; auth columns (`providerId`, `issuer`, `scope`, `passwordHash`, tokens, verification identifiers); SaaS columns (`plan_name`, `role`, `subscription_status`, `invitations.status`); prefixed Stripe identifiers (`cus_`, `sub_`, `prod_`, `price_`, `pi_`, `in_`, `ch_`, `cs_test_`, `acct_`, `evt_`); reference/transaction codes (`*_ref`, `transaction_id`).
- **Temporal & Lifecycle coherence**: `timestamp` / `*_timestamp` and ISO date/time strings stored in `text()`; `updatedAt >= createdAt`; a child's `createdAt` is never before its parent's; `endsAt | endDate > startsAt | startDate`; nullable `deletedAt`/`archivedAt` → `null`; nullable `completedAt`/`shippedAt`/`deliveredAt`/`publishedAt` react to sibling `status`.
- **Content, Media, Storage & Numeric**: object storage keys (`file_key`, `s3_key`, `r2_key`, `object_key`), image URLs & image noun columns (`*_screenshot`, `*_image`, `*_logo`), MIME types, venues/locations, educational institutions, and numeric conventions (`*_cents`, `amount`, `price`, `quantity`, `copies`, `rating`, `percentage`, `port`, `lat`/`lng`).
- **Unique collision salting**: Derived `email`, `username`, and `slug` columns append deterministic suffixes within `maxLength` on collision without mutating already-resolved `firstName`/`name`.
- **Everyday guesses**: Names without a specific rule get a likely value: `action` → `updated`, `environment` → `staging`, a board's `name` → `Weekly Sales Board`, `fontSize` → 12 to 24. These are guesses about your app, so they stay low confidence.
- **Conservative fallback**: Everything else, such as `gstin` or `taxId`, gets plain words or small numbers. `thulir inspect --low-only` lists both kinds.

---

## 3. Constraints

Thulir reads your constraints from the Drizzle schema and generates rows the database accepts:

- **CHECK constraints**: comparisons, `IN`, `BETWEEN`, `LIKE`, regular expressions, `IS NULL`, `CASE`, and common functions such as `length()`, `lower()` and `num_nonnulls()`. If a check says a row belongs to a user _or_ an organization, Thulir links one of them.
- **Unique keys** over one or several columns.
- **Sizes**: `varchar(n)`, `numeric(p, s)`, and keys that are referenced by a shorter column.

Thulir only changes values it generated itself. If a value you set breaks a constraint, the database reports it. Some checks use SQL that Thulir cannot evaluate, such as JSON operators; set those columns in a factory. Triggers, and constraints that exist only in the database and not in your Drizzle schema, are not visible to Thulir.

---

## 4. Decoupled Phase A (Cell DAG) vs. Phase B (SQL Write Order)

Because `plan.push()` expands the entire plan in memory before issuing SQL, **cell generation order is decoupled from SQL insertion order**:

- **Phase A (In-Memory 3-State Lazy Cell Machine)**:
  - Each `(rowId, column)` transitions through `UNVISITED` → `RESOLVING` → `RESOLVED` behind `Proxy` objects for `ctx.row`, `ctx.related()`, and `ctx.children()`.
  - Enables 1:1 peers regardless of FK direction, multi-hop BFS ancestor lookups, and child-to-parent aggregates (`orders.totalCents`).
- **Phase B (Strict Topological ORM Writes)**:
  - Writes tables in FK topological order using your ORM adapter (`insertBatch`, `upsertBatch`).
  - With deterministic PKs (UUID/text), parent aggregates like `orders.totalCents` are inserted directly in one pass with **zero follow-up `UPDATE`s**.
  - When a derived column reads an unassigned DB `serial`/`AUTOINCREMENT` PK (directly or transitively), Thulir tracks taint propagation and backfills only those deferred cells via `adapter.updateBatch` after rows insert.

---

## 5. Cycle Safety & Suspense Async Replay

### Three-Layer Cycle Protection

1. **Compile-time**: `ctx.row` is typed as `Readonly<Omit<InferSelectModel<TTable>, K>>`, blocking direct self-references (`status` reading `row.status`).
2. **Pre-DB (`thulir validate`)**: Runs an in-memory 1-row-per-table resolution pass across your entire schema, factories, matchers, and datasets before touching any database.
3. **Runtime (`CellCycleError`)**: Tracks a global `resolvingStack` with source annotations — e.g. `users#0.firstName (factory) -> users#0.email (built-in heuristic) -> users#0.firstName (factory)` — while allowing valid bidirectional 1:1 table links (`users.username -> userProfiles.handle` and `userProfiles.badge -> users.fullName`).

Dataset filtering only reads static explicit overrides and bound FK parents with static overrides (never invoking sibling generators), guaranteeing zero dataset-induced cycles.

### Suspense-Style Async Replay

If a synchronous generator (or built-in heuristic) reads a sibling or related cell via `Proxy` that triggers an `async` generator or async dataset loader, Thulir catches an internal `PendingCellSignal`, awaits the dependency (keeping the caller on `resolvingStack` so async cycles are still caught), caches it as `RESOLVED`, and replays the consumer with the exact same deterministic `cellSeed`.
