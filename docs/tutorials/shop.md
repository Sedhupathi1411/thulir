<script setup>
import withoutRules from './previews/shop-1.json';
import withRules from './previews/shop-2.json';
</script>

# A Shop Where the Totals Add Up

Random data breaks down as soon as values depend on each other. An order for two mugs should cost twice the price of a mug. In this tutorial you seed a shop on Postgres, find what is wrong with the data, and fix it with a few rules.

It takes about ten minutes. The finished code is in [`examples/shop`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/shop).

## 1. Create the project

```bash
mkdir shop && cd shop
npm init -y && npm pkg set type=module
npm install drizzle-orm @electric-sql/pglite
npm install -D drizzle-kit vitest thulir@beta
```

[PGlite](https://pglite.dev) is Postgres that runs inside Node.js and keeps its data in a folder.

::: code-group

<<< ../../examples/shop/src/db/schema.ts{ts} [src/db/schema.ts]

<<< ../../examples/shop/src/db/index.ts{ts} [src/db/index.ts]

<<< ../../examples/shop/drizzle.config.ts{ts} [drizzle.config.ts]

:::

```bash
npx drizzle-kit push
```

## 2. Start without rules

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

export const thulir = createThulir({ schema });

export const dev = thulir.defineScenario('dev', { seed: 'v1' }, (plan) => {
  plan.addMany(schema.products, 8);
  const customers = plan.addMany(schema.customers, 10);

  plan.forEach(customers, () => {
    const orders = plan.addMany(schema.orders, { min: 1, max: 3 });
    plan.forEach(orders, () => {
      plan.addMany(schema.orderItems, { min: 1, max: 4 });
    });
  });
});

export { db };
```

```bash
npx thulir run dev --mode reset
```

The database accepts all of it, and some of it is good: shipped orders have a shipping date, and pending ones do not. But look closer:

<DataPreview title="Without rules" :tables="withoutRules" open="orders" legend="Does not match: a total and its items, or an item and its product" />

- Order 1 has a total of 160.02, while its items add up to 2,027.84.
- An item's price has nothing to do with the price of its product.
- An "Awesome Cotton Chair" is in the category "Outdoors".

Thulir knows what a price looks like. It cannot know how your shop calculates one, so you tell it.

## 3. Use a real product list

You have a handful of products, and their details belong together. Write them down:

<<< ../../examples/shop/src/catalog.ts{ts}

## 4. Write the rules

Replace the seed:

<<< ../../examples/shop/src/seed.ts{ts}

What is new:

- **`related(schema.products)`** reads the product this item points to, so the item gets the product's price.
- **`children(schema.orderItems)`** reads the items of this order, so the total is their sum. You do not have to think about the order in which values are made.
- **`weightedArrayElement`** makes most orders shipped or paid. Left alone, most would have the column default, `pending`.
- **`plan.upsertMany`** inserts your product list, matching on `sku`.
- **`plan.connect`** gives each order 1 to 4 different products. The first version could put the same product in an order twice.

```bash
npx thulir run dev --mode reset
```

```text
Seeded "dev" (seed: v1): 90 rows written.
  customers    10 added
  products     8 added or updated
  orders       20 added
  order_items  52 added
```

All 20 totals now match their items, and every item has the price of its product:

<DataPreview title="With rules" :tables="withRules" open="orders" />

## 5. Test a query

This query finds the best customers. Cancelled orders must not count:

<<< ../../examples/shop/src/top-customers.ts{ts}

The test says only what matters to it. Thulir fills in the rest, such as the customer's email:

<<< ../../examples/shop/src/top-customers.test.ts{ts}

```bash
npx vitest run
```

`withTestPlan` runs in a transaction and rolls it back, so your 10 customers are still there afterwards, without the test shopper. The test uses very large amounts so that its customer comes first, ahead of the seeded ones.

## Next

- [Two branches, one staging database](./branches-and-staging.md): share the seed with a team
- [Factories, Matchers & Datasets](../customizing-data.md): traits, project-wide rules and larger lists
