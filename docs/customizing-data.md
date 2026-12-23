# Factories, Matchers & Datasets

Out of the box, Thulir fills most columns automatically (`email`, `firstName`, `slug`, `createdAt`, enums, FKs). A column with a fixed default, such as `role: text().default('member')`, gets that default in most rows. When you need custom business logic, reusable traits, or real correlated records, use these three building blocks.

---

## 1. Factories & Traits (`defineFactory`)

Write a factory only for tables that need custom rules, reusable traits, or an explicit `matchBy` key for staging sync:

```ts
// src/seed/factories/users.ts
import { defineFactory } from 'thulir/drizzle';
import { organizations, users } from '../db/schema';

export const userFactory = defineFactory(users, {
  // Natural key used for `mode: 'skipExisting'` hydration (typed strictly to `users` columns)
  matchBy: users.email,
  columns: {
    role: 'member',
    status: 'active',
    // Read linked rows with `related()` and use deterministic `now` instead of `new Date()`
    createdAt: ({ related, faker, now }) =>
      faker.date.between({ from: related(organizations).createdAt, to: now }),
  },
  traits: {
    admin: { role: 'admin' },
    suspended: { status: 'suspended' },
  },
});
```

Compose traits cleanly with full TypeScript safety:

```ts
// src/seed/scenarios/app.ts
plan.add(userFactory.traits.admin, { orgId: acme, email: 'admin@acme.com' });
plan.add(userFactory.traits.admin.traits.suspended, { orgId: acme });
```

### Reading Sibling, Parent, and Child Values

- **`row`**: Read sibling columns on the same row (`completedAt: ({ row, faker }) => row.status === 'done' ? faker.date.recent() : null`).
- **`related(table, viaColumn?)`**: Read a linked parent, 1:1 peer (in either FK direction), M:N peer, or multi-hop ancestor (`related(organizations).currency`). Pass `viaColumn` if two FKs point to the same table (`related(users, orders.buyerId)`).
- **`children(table, viaColumn?)`**: Aggregate linked child rows (`totalCents: ({ children }) => children(orderItems).reduce(...)`).
- **`async` generators**: Async helpers like `hashPassword()` work directly inside any column rule.

::: tip Fast sign-in-able dev passwords
Password hashers (`bcrypt`, `scrypt`, `argon2`) are intentionally slow per call. Hash a single dev password once at module load and reuse it across all seeded users so seeding stays fast and every account can sign in locally:

```ts
const defaultPasswordHash = await hashPassword(process.env.SEED_PASSWORD ?? 'password123');

export const userFactory = defineFactory(users, {
  columns: {
    passwordHash: () => defaultPasswordHash,
  },
});
```
:::

### Columns That Have a Default

Most rows get the column's default, and some get another value, so you see both the usual case and the rest. If Thulir cannot tell which other values are valid, all rows get the default. Set the column yourself for a different mix:

```ts
// Always the default
role: 'member',
// Your own mix
status: ({ faker }) => faker.helpers.arrayElement(['pending', 'paid', 'shipped']),
```

---

## 2. Project-Wide Matchers (`matchers`)

Define repeated column conventions once in `createThulir` instead of repeating them across factories:

```ts
// src/seed/index.ts
const defaultPasswordHash = await hashPassword(process.env.SEED_PASSWORD ?? 'password123');

export const thulir = createThulir({
  schema,
  matchers: [
    // Exact propertyName or SQL column name
    { name: 'password', match: 'passwordHash', generate: () => defaultPasswordHash },
    // RegExp (matched against both propertyName and SQL name)
    {
      name: 'money',
      match: /Cents$/,
      generate: ({ faker }) => faker.number.int({ min: 500, max: 50_000 }),
    },
    // Predicate `(column, table) => boolean`
    {
      name: 'tax-codes',
      match: (col, tbl) => tbl.name === 'organizations' && col.propertyName === 'taxCode',
      generate: ({ faker }) => `TAX-${faker.string.alphanumeric({ length: 8, casing: 'upper' })}`,
    },
  ],
});
```

---

## 3. Correlated Datasets (`defineDataset`)

When sibling columns must come from the same real-world record (like `countryCode`, `city`, and `timezone`), bind an array, JSON import, async loader, or custom `pick(constraints, prng)` function directly to Drizzle columns:

```ts
// src/seed/datasets/geo.ts
import { defineDataset } from 'thulir/drizzle';
import { organizations } from '../db/schema';
import locations from '../data/locations.json' with { type: 'json' };

export const orgGeoDataset = defineDataset({
  name: 'org-geo',
  // Table-scoped bindings: `organizations.city` will never leak onto `users.city`
  columns: {
    countryCode: organizations.countryCode,
    city: organizations.city,
    timezone: organizations.timezone,
  },
  records: locations,
});
```

- All columns on a row bound to the same dataset pick from the exact same record deterministically.
- Adding or reordering records leaves most rows on the record they had: going from 10 to 11 records moves about 1 in 11 rows, all to the new record. List a record twice to make it twice as likely.
- Explicit overrides automatically filter the dataset — passing `{ countryCode: 'US' }` constrains `city` and `timezone` to real US cities.
- Need a large dataset or external library (like `country-state-city`)? Pass `records: async () => ...` (cached once per run) or `pick: (constraints, prng) => ...` instead of a static array.

---

## Next Steps

- Run `npx thulir inspect --low-only` to see which columns still need a matcher or factory ([CLI Reference](./cli.md)).
- Curious how lazy cell resolution, cycle detection, and precedence work internally? See [Data Engine & Cell DAG](./data-engine.md).
