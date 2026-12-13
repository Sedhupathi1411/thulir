# Data Engine & Cell DAG

For every cell `(table, column)`, Thulir resolves its generator in strict, predictable precedence order:

1. **Explicit override** (`plan.add(users, { email: 'admin@acme.com' })`)
2. **Active Factory & Trait rules** (`defineFactory` + `.traits.*`)
3. **Project-wide `matchers`** (`createThulir({ matchers })`)
4. **Column-bound `datasets`** (`createThulir({ datasets })`)
5. **Built-in coherent row-level heuristics → SQL type fallback**

Static `thulir inspect` evaluates the exact same precedence stack so your audit report never drifts from runtime generation.

---

## 1. Factories & Composable Traits (`defineFactory`)

Create factories only for tables that need domain rules, reusable traits, or explicit `matchBy` keys:

```ts
// src/seed/factories/users.ts
import { defineFactory } from 'thulir/drizzle';
import { organizations, users } from '../db/schema';

export const userFactory = defineFactory(users, {
  // Strictly typed to columns of `users` (compile error if a column from another table is passed)
  matchBy: users.email,
  // Optional factory-level seed salt for selective rotation
  seed: 1,
  columns: {
    role: 'member',
    status: 'active',
    // Lazy cross-table traversal + deterministic `now` (never call `new Date()`)
    createdAt: ({ related, faker, now }) =>
      faker.date.between({ from: related(organizations).createdAt, to: now }),
    // Optional per-column seed salt
    bio: {
      seed: 2,
      generate: ({ faker }) => faker.person.bio(),
    },
  },
  traits: {
    admin: { role: 'admin' },
    suspended: { status: 'suspended' },
  },
});

// Traits compose cleanly with full type safety:
plan.add(userFactory.traits.admin.traits.suspended, { orgId: acme });
```

### Compile-Time Self-Cycle Guard

Inside `columns[K]`, `ctx.row` is typed as `Readonly<Omit<InferSelectModel<TTable>, K>>`, so `columns.status` cannot accidentally read `row.status`.

---

## 2. Project-Wide `matchers`

Define repeated cross-table conventions once in `createThulir`:

```ts
// src/seed/index.ts
export const thulir = createThulir({
  schema,
  matchers: [
    // Exact propertyName or SQL column name
    { name: 'password', match: 'passwordHash', generate: () => hashPassword('demo123') },
    // RegExp (matched against both propertyName and SQL name)
    {
      name: 'money',
      match: /Cents$/,
      generate: ({ faker }) => faker.number.int({ min: 500, max: 50_000 }),
    },
    // Predicate `(column, table) => boolean`
    {
      name: 'stripe-ids',
      match: (col, tbl) => tbl.name === 'organizations' && col.propertyName.startsWith('stripe'),
      generate: ({ faker }) => `cus_${faker.string.alphanumeric(14)}`,
    },
  ],
});
```

---

## 3. Correlated User `datasets` (`defineDataset`)

Thulir's core stays dataset-free. To keep sibling columns aligned to real-world records (`countryCode`, `city`, `timezone`, `currency`), bind your own array, JSON import, async loader, or library picker directly to Drizzle schema columns (zero magic strings):

```ts
// src/seed/datasets/geo.ts
import { defineDataset } from 'thulir/drizzle';
import { organizations } from '../db/schema';
import locations from '../data/locations.json' with { type: 'json' };

export const orgGeoDataset = defineDataset({
  name: 'org-geo',
  // Columns are table-scoped predicates — `organizations.city` never leaks onto `users.city`
  columns: {
    countryCode: organizations.countryCode,
    city: organizations.city,
    timezone: organizations.timezone,
  },
  // Accepts static array/JSON, sync/async loader `() => Promise<Record[]>`, or `pick(constraints, prng)`
  records: locations,
});
```

- All columns on a row belonging to the same dataset share one deterministic record seeded via `deriveDatasetSeed`.
- Explicit static overrides (`{ countryCode: 'IN' }`) and bound FK parents with static overrides (`countryCode: india`) automatically filter the dataset to matching records — without ever invoking sibling generators, guaranteeing zero dataset-induced cycles.
- Async loaders (`records: async () => ...`) are cached once per execution.

---

## 4. Built-In Coherent Row Heuristics

Without any factories or matchers, Thulir automatically aligns sibling columns on the same row:

- **Table-aware `name`**: `organizations.name` → `company.name()`, `users.name` → `person.fullName()`, `products.name` → `commerce.productName()`, plus project/country/state/city tables.
- **Identity coherence**: `(firstName, lastName)` → `fullName`, `email`, `username`; `(name | title)` → `slug`.
- **Temporal coherence**: `updatedAt >= createdAt`; `endsAt | endDate > startsAt | startDate`; nullable `deletedAt`/`archivedAt` → `null`; nullable `completedAt`/`shippedAt`/`deliveredAt`/`publishedAt` react to sibling `status`.
- **Unique collision salting**: Derived `email`, `username`, and `slug` columns append deterministic suffixes within `maxLength` on collision without mutating already-resolved `firstName`/`name`.
- **Conservative fallback**: Ambiguous domain columns (`gstin`, `code`, `taxId`) intentionally fall back to low-confidence SQL primitives so `thulir inspect --low-only` highlights them clearly.

---

## 5. Lazy Cell DAG: `row`, `related()`, `children()`, Cycles & Async Replay

Because Phase A resolves cell values in memory before Phase B issues SQL, value generation order is decoupled from SQL insertion order:

- **`ctx.row`**: 3-state lazy `Proxy` (`UNVISITED` / `RESOLVING` / `RESOLVED`) — sibling columns resolve on demand regardless of column order.
- **`ctx.related(table, viaColumn?)`**:
  - Direct FK parent (`related(products).priceCents`)
  - 1:1 peer regardless of FK direction (`users.username` reading `related(userProfiles).handle`)
  - M:N join peers (`orgMemberships` reading both `related(users)` and `related(organizations)`)
  - Multi-hop traversal (`orderItems` → `orders` → `users` → `organizations`)
  - Optional `viaColumn` disambiguates multiple FKs/paths (`related(users, orders.buyerId)`).
- **`ctx.children(table, viaColumn?)`**: Aggregates linked child rows (`orders.totalCents` summing `children(orderItems)`). With deterministic UUID PKs, the aggregate is inserted in one pass with zero `UPDATE`s; when a cell depends on a DB-assigned `serial`/`AUTOINCREMENT` PK, Thulir automatically backfills it via `updateBatch` after insert.
- **Cycle detection (`CellCycleError`)**: Tracks active cells globally and reports exact source traces (e.g. `users#0.firstName (factory) -> users#0.email (built-in heuristic) -> users#0.firstName (factory)`), while allowing valid bidirectional 1:1 table links.
- **Suspense-style async replay**: If a sync `row.*` or `related().*` read hits an unresolved `async` generator or async dataset loader, Thulir awaits the dependency, caches it as `RESOLVED`, and replays the consumer with the exact same deterministic `cellSeed`.
