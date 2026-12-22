# Plans, Scenarios & Tests

You describe your seed data using a `plan` builder. Nothing touches the database until `await plan.push()` (or `thulir.runScenario(...)`) runs — and the exact same builder works for local dev seeds, staging presets, and automated tests.

---

## Adding Rows & Linking Foreign Keys

Pass any Drizzle table to `plan.add` or `plan.addMany`. Both return handles you can pass directly into foreign key columns — no hardcoded IDs needed.

For fixed lookup tables like `plans` or `countries`, use `plan.upsert` or `plan.upsertMany` so rows are inserted once and updated in place on re-runs. On an existing row, only the columns you pass are updated: the primary key and everything else keep their stored values.

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import * as schema from './db/schema';

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
});

export const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  // Reference rows: safe to re-run without duplicates
  plan.upsertMany(
    schema.countries,
    [
      { code: 'IN', name: 'India', currency: 'INR' },
      { code: 'US', name: 'United States', currency: 'USD' },
    ],
    { on: schema.countries.code },
  );

  // Single reference row returns a handle you can pass to foreign keys
  const proPlan = plan.upsert(
    schema.plans,
    { code: 'pro', name: 'Pro', priceCents: 2900 },
    { on: schema.plans.code },
  );

  // Single row with overrides; returns a handle for foreign keys
  const acme = plan.add(schema.organizations, {
    slug: 'acme',
    name: 'Acme Corp',
    planId: proPlan,
  });

  // Fixed count or `{ min, max }` range
  plan.add(schema.users, { orgId: acme, email: 'admin@acme.com', role: 'admin' });
  plan.addMany(schema.users, { min: 5, max: 10 }, { orgId: acme });
});
```

---

## Repeating Nested Data (`forEach` & `pickFrom`)

Use `plan.forEach` to generate child rows for every parent row in a batch. Inside the callback, foreign keys pointing to the current parent are filled in automatically:

```ts
// src/seed.ts
const orgs = plan.addMany(schema.organizations, 5);

plan.forEach(orgs, () => {
  // `orgId` is automatically linked to each organization
  plan.addMany(schema.users, { min: 3, max: 6 });
});
```

You can nest `plan.forEach` as deeply as your schema goes, and use `plan.pickFrom(...)` to pick a random row from a scoped parent batch:

```ts
// src/seed.ts
const orgs = plan.addMany(schema.organizations, 5);

plan.forEach(orgs, () => {
  const orgProducts = plan.addMany(schema.products, { min: 4, max: 8 });
  const orgUsers = plan.addMany(schema.users, { min: 3, max: 6 });

  plan.forEach(orgUsers, () => {
    plan.add(schema.userProfiles); // `userId` linked automatically
    plan.add(schema.orgMemberships); // both `orgId` and `userId` linked automatically

    const userOrders = plan.addMany(schema.orders, { min: 1, max: 3 });
    plan.forEach(userOrders, () => {
      plan.addMany(
        schema.orderItems,
        { min: 1, max: 4 },
        {
          // Only picks from THIS organization's products
          productId: plan.pickFrom(orgProducts),
        },
      );
    });
  });
});
```

::: tip When a table has two foreign keys to the same parent
If a table has two columns pointing to the same parent table (for example, `tasks.createdById` and `tasks.assigneeId` both pointing to `users`), Thulir won't guess which one to auto-fill. Accept the callback argument and pass the columns explicitly:

```ts
// src/seed.ts
plan.forEach(orgUsers, (user) => {
  plan.addMany(schema.tasks, 2, { createdById: user, assigneeId: user });
});
```
:::

---

## Many-to-Many Joins (`connect`)

Use `plan.connect` to link two batches through a join table without writing nested loops or checking for duplicate pairs:

```ts
// src/seed.ts
const orgs = plan.addMany(schema.organizations, 4);
const poolUsers = plan.addMany(schema.users, 12);

plan.connect(schema.orgMemberships, poolUsers, orgs, {
  perLeft: { min: 1, max: 3 },
  overrides: {
    role: ({ index }) => (index === 0 ? 'owner' : 'member'),
  },
});
```

- Pairs are always unique — duplicates are never generated, and any pairs you already added earlier in the plan are skipped automatically.
- For self-joins (like `user_follows` where both foreign keys point to `users`), pass `leftColumn` and `rightColumn` (e.g. `leftColumn: schema.userFollows.followerId, rightColumn: schema.userFollows.followeeId`). Thulir also ensures a row is never connected to itself.

---

## Reusing Scenarios (`.with()`, `include`, & `group`)

### Presets for local dev vs. staging (`.with()`)

Write your app's scenario once with parameters, then derive named presets for different environments:

```ts
// src/seed.ts
export const appScenario = thulir.defineScenario(
  'app',
  { seed: 'v1' },
  (plan, params: { orgs?: number } = {}) => {
    const orgs = plan.addMany(schema.organizations, params.orgs ?? 3);
    plan.forEach(orgs, () => {
      plan.addMany(schema.users, { min: 3, max: 6 });
    });
  },
);

export const localDev = appScenario.with({ orgs: 2 }, { name: 'local-dev' });
export const staging = appScenario.with({ orgs: 15 }, { name: 'staging' });
```

### Sharing common setup (`plan.include`)

If several scenarios share the same reference tables or demo accounts, extract a small scenario and return its handles so other scenarios can reuse them:

```ts
// src/seed.ts
export const referenceData = thulir.defineScenario('reference', (plan) => {
  const proPlan = plan.upsert(
    schema.plans,
    { code: 'pro', name: 'Pro', priceCents: 2900 },
    { on: schema.plans.code },
  );
  return { proPlan };
});

export const demoScenario = thulir.defineScenario('demo', { seed: 'v1' }, (plan) => {
  const { proPlan } = plan.include(referenceData);
  plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp', planId: proPlan });
});
```

### Keeping sibling batches independent (`plan.group`)

When one scenario adds two separate batches to the same table (for example, a hand-crafted demo org plus a batch of generated orgs), wrap each batch in `plan.group('name', () => ...)`. Grouping keeps each batch's generated data isolated so adding or removing rows in one group never shifts the values generated in another.

```ts
// src/seed.ts
plan.group('demo-tenant', () => {
  plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
});

plan.group('generated-tenants', () => {
  plan.addMany(schema.organizations, 5);
});
```

---

## Isolated Tests (`withTestPlan`)

Use `thulir.withTestPlan` in Vitest or Jest to seed only the rows each test needs:

```ts
// src/app.test.ts
import { expect, it } from 'vitest';
import { createApp } from './app';
import { db } from './db';
import * as schema from './db/schema';
import { thulir } from './seed';

it('blocks suspended users from creating tasks', () =>
  thulir.withTestPlan(db, { seed: 'blocks-suspended' }, async (tx, plan) => {
    // Only declare the user — its required parent organization is created automatically
    const user = plan.add(schema.users, { status: 'suspended' });
    const seeded = await plan.push();

    const res = await createApp(tx).request(`/users/${seeded.get(user).id}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ title: 'Blocked task' }),
    });
    expect(res.status).toBe(403);
  }));
```

- **Automatic rollback**: `withTestPlan` runs inside a database transaction and always rolls back when your callback finishes (on both pass and failure), leaving zero leftover rows.
- **Auto-created parents**: If the plan has no row at all for a required parent (such as `users` without `organizations`), Thulir creates the minimal parent chain automatically — using any [factory defaults](./customizing-data.md) you've registered.
- **Typed row handles**: Call `seeded.get(ref)` after `await plan.push()` to read the inserted row (including generated IDs and columns). You can also pass factory traits like `plan.add(userFactory.traits.suspended)` — see [Factories, Matchers & Datasets](./customizing-data.md).

- **Its own seed**: Without a `seed`, `withTestPlan` uses one derived from your project seed, so test rows do not clash with rows your scenarios already inserted.

::: tip Which drivers work with `withTestPlan`
It needs transactions that can be rolled back: `postgres.js`, `pg`, `drizzle-orm/neon-serverless`, PGlite, libSQL/Turso, `better-sqlite3` and `bun:sqlite`.

Cloudflare D1, Durable Objects and `drizzle-orm/neon-http` have no such transactions, so `withTestPlan` refuses to run on them. Use a local SQLite or PGlite database for these tests instead.

`better-sqlite3` and `bun:sqlite` have a single connection, so tests that share one cannot overlap (`test.concurrent`).
:::

---

## Links You Leave Out

When you do not say which parent a row has, Thulir picks one from the rows in your plan, wherever they are declared:

```ts
plan.addMany(schema.organizations, 5);
plan.addMany(schema.users, 40); // spread over the 5 organizations
plan.addMany(schema.tasks, 200); // the assignee is a user of the task's own organization
```

- **Children spread over all parents.** Adding a parent later moves only a few of them.
- **The links of one row agree.** A task, its project and its assignee share an organization. A vote's chat is the chat of its message.
- **`userId` and `ownerId` agree too**, so an attachment belongs to the owner of its post. The exceptions are tables where people act on each other's records, such as comments, likes, reviews and members. Thulir recognises those by name, or by a unique key such as `(userId, postId)`.
- **Children are created after their parents**, when Thulir generates both dates.

A link you set yourself is never changed. If nothing fits, such as an organization without any users, Thulir uses a parent that does not match rather than failing, so create users inside the `forEach` when that matters. Optional foreign keys stay `null` unless you set them or use `fillRemaining`, which leaves one `null` when no parent fits.

If Thulir guesses wrong, set the link: `plan.add(schema.tasks, { assigneeId: user })`.

---

## Reference: Plan Methods

| Method                                       | What it does                                                                                 | Returns          |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------- |
| `plan.add(target, overrides?)`               | Add 1 row                                                                                    | `RowRef<T>`      |
| `plan.addMany(target, count, opts?)`         | Add `number` or `{ min, max }` rows (accepts overrides or `{ forEach, overrides }`)          | `RowsRef<T>`     |
| `plan.upsert(target, values, { on })`        | Insert or update 1 reference row by a unique column (checks required fields)                 | `RowRef<T>`      |
| `plan.upsertMany(target, rows, { on })`      | Insert or update multiple reference rows (`plans`, `countries`, roles)                       | `RowsRef<T>`     |
| `plan.forEach(source, (item) => ...)`        | Repeat nested rows for each item in a batch, auto-linking parent foreign keys                | `void`           |
| `plan.connect(joinTable, left, right, opts)` | Create unique many-to-many join rows without duplicates or self-links                        | `RowsRef<T>`     |
| `plan.pickFrom(source)`                      | Deterministically pick a foreign key from a scoped batch of rows                             | `PickFromRef<T>` |
| `plan.group(name, () => ...)`                | Give a batch its own isolated name when adding multiple batches to the same table            | `TResult`        |
| `plan.include(scenario)`                     | Reuse another scenario inside the current plan and get its returned handles                  | `TResult`        |
| `plan.fillRemaining({ count })`              | Populate any schema tables you didn't mention explicitly, wiring FKs to existing parent rows | `void`           |

::: details `fillRemaining`, composite foreign keys, and circular foreign keys

- **`fillRemaining({ count })`**: Wires both required and non-unique nullable foreign keys across already-available parent rows instead of creating extra orphan auto-parents, and automatically deduplicates many-to-many join tables with composite primary or unique keys so composite-key collisions do not happen.
- **Composite foreign keys**: Multi-column foreign keys (such as tenant-scoped `(tenantId, userId)` references) are extracted from Drizzle and wired coherently so companion columns always resolve to the same parent row.
- **Nullable circular FKs** (most common — e.g. `organizations.ownerId` pointing to `users.id` while `users.orgId` points to `organizations.id`, or self-references like `employees.managerId`): Thulir inserts the row with `null` first, patches the foreign key after the target row exists, and clears the reference before deleting in `mode: 'reset'`.
- **Non-nullable circular FKs** (e.g. Postgres `DEFERRABLE INITIALLY DEFERRED` constraints): Thulir pre-generates deterministic IDs and inserts both rows inside the same transaction.

:::
