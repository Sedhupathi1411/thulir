# Deferred Graph Plans, Scenarios & Test Isolation

Both **seed scenarios** and **integration tests** use the exact same deferred graph builder (`plan.*`). Nothing touches the database until `await plan.push()` runs.

---

## Core Plan Primitives

| Method                                       | Purpose                                                                                | Returns          |
| -------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------- |
| `plan.add(target, overrides?)`               | Insert 1 row                                                                           | `RowRef<T>`      |
| `plan.addMany(target, count, opts?)`         | Insert `number` or `{ min, max }` rows (supports `{ forEach, overrides }`)             | `RowsRef<T>`     |
| `plan.upsert(target, values, { on })`        | Idempotent single reference row (strictly checks `.notNull()` insert keys)             | `RowRef<T>`      |
| `plan.upsertMany(target, rows, { on })`      | Bulk idempotent reference tables (`countries`, `plans`)                                | `RowsRef<T>`     |
| `plan.forEach(source, (item) => ...)`        | Symbolic subgraph template over `RowsRef` or mixed `[admin, members]`                  | `void`           |
| `plan.connect(joinTable, left, right, opts)` | Deterministic M:N join sampling unique `(left, right)` pairs without replacement       | `RowsRef<T>`     |
| `plan.pickFrom(source)`                      | Deterministic FK sampling from a scoped pool (`productId: plan.pickFrom(orgProducts)`) | `PickFromRef<T>` |
| `plan.group(name, () => ...)`                | Isolates deterministic `rowPath` addresses for sibling same-table cohorts              | `TResult`        |
| `plan.include(scenario)`                     | Composes reusable scenarios and returns their typed handles                            | `TResult`        |
| `plan.fillRemaining({ count })`              | Opt-in helper to populate any unmentioned schema tables in topo order                  | `void`           |

---

## Nested `forEach` & Scoped FK Inheritance

Inside `plan.forEach`, active ancestor `RowRef`s are tracked lexically per iteration:

```ts
// src/seed/scenarios/app.ts
plan.group('generated-tenants', () => {
  const orgs = plan.addMany(organizations, 5, { planId: pro });

  plan.forEach(orgs, () => {
    // orgId auto-inherited from `orgs`
    const orgProducts = plan.addMany(products, { min: 4, max: 8 });
    const orgUsers = plan.addMany(userFactory, { min: 3, max: 6 });

    plan.forEach(orgUsers, () => {
      plan.add(userProfiles); // userId auto-inherited
      plan.add(orgMemberships); // BOTH orgId and userId auto-inherited!

      const userOrders = plan.addMany(orderFactory, { min: 1, max: 3 });
      plan.forEach(userOrders, () => {
        plan.addMany(
          orderItemFactory,
          { min: 1, max: 4 },
          {
            // Lexical scoping ensures `orgProducts` only contains THIS org's products
            productId: plan.pickFrom(orgProducts),
          },
        );
      });
    });
  });
});
```

- If an inner table has **2+ FKs** pointing to the same in-scope ancestor table (e.g. `tasks.createdById` and `tasks.assigneeId` both targeting `users`) and none is explicitly bound, Thulir refuses to guess and fails validation with `AMBIGUOUS_SCOPED_FK`.

---

## Many-to-Many Joins (`plan.connect`)

```ts
// src/seed/scenarios/app.ts
plan.connect(orgMemberships, poolUsers, orgs, {
  perLeft: { min: 1, max: 3 },
  // Optional when a join table has multiple FKs to the same table (e.g. self-M:N `user_follows`):
  // leftColumn: userFollows.followerId,
  // rightColumn: userFollows.followeeId,
  overrides: {
    role: ({ index }) => (index === 0 ? 'owner' : 'member'),
  },
});
```

`plan.connect` uses `deriveConnectSeed` + Fisher-Yates distinct sampling so pairs never duplicate (including skipping any pairs already added explicitly earlier in the plan) and self-M:N joins never connect a row to itself.

---

## Parameterized Scenarios (`.with()`)

Write your app's data story once and derive cleanly named presets for CLI and CI:

```ts
// src/seed/scenarios/app.ts
export const appScenario = thulir.defineScenario(
  'app',
  { seed: 'v1' },
  (plan, params: { orgs?: number } = {}) => {
    // ...
  },
);

export const localDevScenario = appScenario.with({ orgs: 2 }, { name: 'local-dev' });
export const stagingScenario = appScenario.with({ orgs: 15 }, { name: 'staging' });
```

---

## Circular Foreign Keys

- **Nullable circular FKs** (very common — e.g. `organizations.ownerId (nullable) -> users.id` paired with `users.orgId (NOT NULL) -> organizations.id`, or self-references like `employees.managerId`): Thulir's topological sort automatically breaks the cycle on the nullable edge, inserts with `null`, patches the FK via ORM `updateBatch`, and nulls out the cycle column before deleting in `mode: 'reset'`.
- **Non-nullable circular FKs** (rare — e.g. Postgres `DEFERRABLE INITIALLY DEFERRED`): `validatePlan` emits a `SCHEMA_CYCLE` warning rather than crashing, and `executePlan` binds pre-generated deterministic PKs inside the single `runAtomic` transaction.

---

## Isolated Tests (`withTestPlan`) & Auto-Parent Synthesis

```ts
// src/app.test.ts
it('blocks suspended users from creating tasks', () =>
  thulir.withTestPlan(db, { seed: 'blocks-suspended' }, async (tx, plan) => {
    // Missing required parents (organization -> country) are auto-synthesized using registered factories
    const user = plan.add(userFactory.traits.suspended);
    const seeded = await plan.push();

    const res = await createApp(tx).request(`/users/${seeded.get(user).id}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ id: 't1', title: 'Blocked' }),
    });
    expect(res.status).toBe(403);
  }));
```

- `withTestPlan` opens a Drizzle transaction, executes your test assertions against `tx`, and always rolls back cleanly (on both pass and failure) so tests leave zero residual database state.
- Missing required (`NOT NULL`) FK parents are synthesized automatically in minimal deduplicated chains via `synthesizeAutoParents`.
