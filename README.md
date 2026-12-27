<p align="center"><img src="./docs/public/logo.svg" width="96" alt="Thulir sprout logo"></p>

# Thulir (துளிர்)

**Fill your dev and staging databases with realistic data that stays the same for everyone.**

Thulir reads your [Drizzle](https://orm.drizzle.team) schema and generates connected, believable rows. Run it on your laptop, on a teammate's machine or on staging: same seed, same users, same ids.

```ts
plan.addMany(schema.users, 50);
```

That is enough. Names match emails, foreign keys point at real rows, and unique and CHECK constraints hold.

<img src="./docs/public/demo.svg" width="720" alt="An empty database is seeded with users. Running the command again gives the same rows.">

> **Status:** beta. Supports Drizzle on **Postgres** and **SQLite**. The API may still change before 1.0.

## Why use it

- **Everyone sees the same data.** "Look at order 42" means the same order on every machine.
- **Branches do not disturb each other.** Adding a table, a column or more rows leaves the existing rows as they are. One shared `faker.seed()` cannot do this: any new call shifts everything after it.
- **Safe on shared staging.** `skipExisting` adds what is missing and never touches rows your team has edited.
- **Hard to wipe the wrong database.** `reset` refuses a remote database until you name it.
- **Little to maintain.** Most tables need no setup, so a schema change rarely breaks the seed.
- **Works in tests too.** `withTestPlan` creates the rows a test needs, including their parents, and rolls back afterwards.

## Quickstart

You need Node.js 22.18 or newer, and a project with a Drizzle schema whose tables already exist in the database. If they do not yet, create them with your migrations or `npx drizzle-kit push`.

**1. Install**

```bash
npm install -D thulir@beta
```

**2. Create `src/seed.ts`.** Point the two imports at your own `db` and schema files, and use your own tables and columns in place of `organizations`, `users` and `orgId`:

```ts
import { createThulir } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

export const thulir = createThulir({ schema });

export const dev = thulir.defineScenario('dev', { seed: 'v1' }, (plan) => {
  const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  plan.addMany(schema.users, 10, { orgId: acme });
});

export { db };
```

**3. Preview, then seed** (your `.env` files are read automatically)

```bash
npx thulir run dev --dry-run --show-samples   # writes nothing
npx thulir run dev --mode reset               # clears your tables, then seeds
```

Run the last command again and you get exactly the same rows.

Not sure what Thulir makes of your columns? `npx thulir inspect` lists each one and how it will be filled. It needs no setup.

## Add your own rules

```ts
const userFactory = defineFactory(schema.users, {
  columns: {
    plan: 'free',
    handle: ({ row }) => `@${row.username}`,
  },
  traits: { admin: { role: 'admin' } },
});

plan.add(userFactory.traits.admin, { email: 'admin@acme.test' });
```

Rules can also cover every table at once (`matchers`), or draw from real lists such as cities (`defineDataset`). See [Factories, Matchers & Datasets](./docs/customizing-data.md).

## Seed a shared staging database

```bash
npx thulir run staging --mode skipExisting
```

Rows that exist are kept, including manual edits. New rows link to the ones already there. The [staging guide](./docs/staging.md) covers setup, protecting production, and running it from CI.

## Use it in tests

```ts
await thulir.withTestPlan(db, async (tx, plan) => {
  const order = plan.add(schema.orders, { status: 'paid' }); // its customer is created too
  const seeded = await plan.push();

  expect(await refund(tx, seeded.get(order).id)).toBe('refunded');
}); // everything is rolled back
```

## Supported databases

| Database                                         | Transactions | Notes                                                       |
| ------------------------------------------------ | ------------ | ----------------------------------------------------------- |
| Postgres, Supabase, Neon (WebSocket), Hyperdrive | Yes          | Tested with `pg`, `postgres.js`, Neon and PGlite drivers    |
| Neon HTTP                                        | No           | No `withTestPlan`                                           |
| SQLite, Turso / libSQL, Bun                      | Yes          |                                                             |
| Cloudflare D1, Durable Objects                   | No           | No `withTestPlan`. See the [guide](./docs/cloudflare-d1.md) |

Without transactions, a seed that fails half-way leaves the rows it already wrote. Drizzle ORM 0.36.4 and newer is supported, including the 1.0 release candidate. MySQL is not supported yet.

## Known limits

- **Made for thousands of rows, not millions.** All rows are built in memory, at a few hundred to a few thousand per second, depending on the schema.
- **Constraints must be in your Drizzle schema.** Thulir cannot see triggers, or constraints that exist only in the database.
- **A few constraints need your help**, such as a CHECK that looks inside JSON. The database rejects those rows until you set the column in a factory.
- **Values are plausible, not meaningful.** Descriptions are placeholder text, statuses are guesses, and an order's total does not add up from its items. Use a [factory](./docs/customizing-data.md) where that matters. `npx thulir inspect --low-only` lists the columns Thulir had to guess.
- **`skipExisting` needs something to recognise a row by**: a unique column or `matchBy`. It tells you which tables have neither.
- **Upgrading Thulir can change generated values.** Pin the version if you depend on exact ones.

## Documentation

- [Getting Started](./docs/getting-started.md)
- [Tutorials](https://thulir-docs.pages.dev/tutorials/): a blog, a shop, and two branches sharing a staging database
- [Plans, Scenarios & Tests](./docs/plans-and-scenarios.md)
- [Factories, Matchers & Datasets](./docs/customizing-data.md)
- [Shared Staging Databases](./docs/staging.md)
- [Better Auth: Users Who Can Sign In](./docs/better-auth.md)
- [CLI Reference](./docs/cli.md)
- [Compared with drizzle-seed and your own script](./docs/comparison.md)
- [Cloudflare D1 & Durable Objects](./docs/cloudflare-d1.md)
- [How it stays deterministic](./docs/determinism-and-staging.md) and [how values are generated](./docs/data-engine.md)

Runnable projects are in [`examples/`](./examples): the tutorial apps, Hono with SQLite, Cloudflare D1, Durable Objects, Hyperdrive and Neon.

## License

[MIT](./LICENSE)
