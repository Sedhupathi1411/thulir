# Seeding a Shared Staging Database

A staging database is shared. Teammates edit rows by hand, testers bookmark links, and several branches deploy to it. This guide keeps it filled with useful data without wiping anyone's work.

It uses three habits:

1. Seed with `skipExisting`, so existing rows are left alone.
2. Name your databases, so `reset` can never hit the wrong one.
3. Run the seed from CI, so staging always matches the main branch.

---

## 1. Write a staging scenario

Give the rows people rely on fixed, readable values. Generate the rest.

```ts
// src/seed.ts
import { createThulir, defineFactory } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

const taskFactory = defineFactory(schema.tasks, {
  // `tasks` has no unique column, so tell Thulir how to recognise its rows
  matchBy: schema.tasks.title,
});

export const thulir = createThulir({ schema, factories: [taskFactory] });

export const staging = thulir.defineScenario('staging', { seed: 'v1' }, (plan) => {
  const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  const admin = plan.add(schema.users, { orgId: acme, email: 'admin@acme.test' });
  const team = plan.addMany(schema.users, 20, { orgId: acme });

  plan.addMany(taskFactory, 100, { orgId: acme, assigneeId: plan.pickFrom([admin, team]) });
});

export { db };
```

## 2. Seed it without overwriting anything

```bash
npx thulir run staging --mode skipExisting
```

The first run inserts everything. Later runs insert only what is missing:

- A row that already exists is kept exactly as it is, including edits made by hand.
- New rows link to the rows that are really in the database, even if their ids differ.
- When you add a table or a column to the seed, the values of the other rows do not change.
- A seeded row that someone deleted comes back, because it is missing.

`skipExisting` never updates and never deletes. If you rename a user in the seed, the user in staging keeps the old name. To change a row that is already there, use [`plan.upsert`](./plans-and-scenarios.md).

::: warning Rows need something to be recognised by
Thulir finds existing rows by `matchBy`, a unique column, a multi-column unique key, or a primary key that it generated. A table with only an auto-increment `id` has none of these, so every run would add its rows again. `thulir run` lists such tables when it finishes. Add `matchBy` to their factory, as in step 1.

Choose a column that people are unlikely to edit. If a tester changes the value, Thulir no longer recognises the row and inserts it again.
:::

## 3. Name your databases

`reset` deletes every row in your schema's tables. List the databases where that is acceptable, and the ones where it never is:

```ts
export const thulir = createThulir({
  schema,
  targets: {
    resettable: ['ep-staging-123.eu-central-1.aws.neon.tech/app'],
    protected: ['ep-prod-456.eu-central-1.aws.neon.tech'],
  },
});
```

Any remote database that is not on the `resettable` list asks for confirmation. In CI, where nobody can answer, it is refused. A `protected` database is always refused. See [Which Database Will This Clear?](./cli.md#which-database-will-this-clear) for the exact rules and for what Thulir cannot detect.

## 4. Run it from CI

Seed after migrations, on every push to your main branch:

```yaml
# .github/workflows/staging.yml
name: Staging
on:
  push:
    branches: [main]

concurrency: staging # Never seed twice at the same time

jobs:
  seed:
    runs-on: ubuntu-latest
    env:
      DATABASE_URL: ${{ secrets.STAGING_DATABASE_URL }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx drizzle-kit migrate
      - run: npx thulir run staging --mode skipExisting
```

On pull requests, `npx thulir validate` finds a broken seed without a database.

## 5. Start over when you need to

Name the database you mean to clear:

```bash
npx thulir run staging --mode reset --target ep-staging-123.eu-central-1.aws.neon.tech/app
```

The same seed gives the same rows with the same ids, so bookmarked links like `/tasks/42` still open the same task afterwards.

::: tip Preview branches
For a database that belongs to one pull request, such as a Neon branch, use `reset` every time. There is nobody's work to protect.
:::

---

## What to check first

- **Triggers** run as usual and can change or reject rows. Thulir does not see them.
- **Constraints that exist only in the database**, not in your Drizzle schema, are also invisible to Thulir.
- **Cloudflare D1, Durable Objects and Neon HTTP** have no transactions here. A failed run can leave a table half filled. Running `skipExisting` again fills in the rest.
- **Row-level security** applies to the seed user like anyone else. Seed as the table owner.
