import { DatabaseSync } from 'node:sqlite';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { describe, expect, it } from 'vitest';
import { createThulir, defineDataset, defineFactory } from '../src/index.ts';

const countries = sqliteTable('countries', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  currency: text('currency').notNull(),
});

const organizations = sqliteTable('organizations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  countryCode: text('country_code')
    .notNull()
    .references(() => countries.code),
  city: text('city').notNull(),
  timezone: text('timezone').notNull(),
  currency: text('currency').notNull(),
  gstin: text('gstin'),
});

const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  orgId: text('org_id')
    .notNull()
    .references(() => organizations.id),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: text('email').notNull().unique(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
});

const userProfiles = sqliteTable('user_profiles', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  handle: text('handle').notNull().unique(),
  city: text('city').notNull(),
});

const products = sqliteTable('products', {
  id: text('id').primaryKey(),
  orgId: text('org_id')
    .notNull()
    .references(() => organizations.id),
  name: text('name').notNull(),
  priceCents: integer('price_cents').notNull(),
});

const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  status: text('status', { enum: ['pending', 'delivered'] }).notNull(),
  totalCents: integer('total_cents').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  shippedAt: integer('shipped_at', { mode: 'timestamp_ms' }),
});

const orderItems = sqliteTable('order_items', {
  id: text('id').primaryKey(),
  orderId: text('order_id')
    .notNull()
    .references(() => orders.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  quantity: integer('quantity').notNull(),
  unitPriceCents: integer('unit_price_cents').notNull(),
  currency: text('currency').notNull(),
});

const serialOrders = sqliteTable('serial_orders', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  itemSummary: text('item_summary').notNull(),
});

const serialOrderItems = sqliteTable('serial_order_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  orderId: integer('order_id')
    .notNull()
    .references(() => serialOrders.id),
  code: text('code').notNull().unique(),
});

const schema = {
  countries,
  organizations,
  users,
  userProfiles,
  products,
  orders,
  orderItems,
  serialOrders,
  serialOrderItems,
};

function createTestSqliteDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE countries (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      currency TEXT NOT NULL
    );
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      country_code TEXT NOT NULL REFERENCES countries(code),
      city TEXT NOT NULL,
      timezone TEXT NOT NULL,
      currency TEXT NOT NULL,
      gstin TEXT
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    );
    CREATE TABLE user_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
      handle TEXT NOT NULL UNIQUE,
      city TEXT NOT NULL
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      price_cents INTEGER NOT NULL
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      shipped_at INTEGER
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      currency TEXT NOT NULL
    );
    CREATE TABLE serial_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_summary TEXT NOT NULL
    );
    CREATE TABLE serial_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES serial_orders(id),
      code TEXT NOT NULL UNIQUE
    );
  `);

  const executedStatements: string[] = [];

  const db = drizzle(
    async (sqlStr, params, method) => {
      executedStatements.push(sqlStr);
      const stmt = sqlite.prepare(sqlStr);
      const bound = params as (string | number | Uint8Array | null)[];
      if (method === 'run') {
        stmt.run(...bound);
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === 'get') {
        const row = stmt.get(...bound);
        return { rows: row ? (row as unknown[]) : [] };
      }
      return { rows: stmt.all(...bound) as unknown[][] };
    },
    { schema },
  );

  return { db, sqlite, executedStatements };
}

describe('Phase 2 Data Engine & Cell DAG — real in-memory SQLite + Drizzle', () => {
  it('wires column-bound datasets (static, async loader, picker), matchers, 1:1 peers, multi-hop related(), and children() aggregates in a single INSERT pass', async () => {
    const { db, executedStatements } = createTestSqliteDb();

    let loaderCalls = 0;
    const orgGeoDataset = defineDataset({
      name: 'org-geo',
      columns: {
        countryCode: organizations.countryCode,
        city: organizations.city,
        timezone: organizations.timezone,
        currency: organizations.currency,
      },
      records: async () => {
        loaderCalls++;
        await Promise.resolve();
        return [
          { countryCode: 'IN', city: 'Chennai', timezone: 'Asia/Kolkata', currency: 'INR' },
          { countryCode: 'IN', city: 'Bengaluru', timezone: 'Asia/Kolkata', currency: 'INR' },
          {
            countryCode: 'US',
            city: 'San Francisco',
            timezone: 'America/Los_Angeles',
            currency: 'USD',
          },
        ];
      },
    });

    const profileCityDataset = defineDataset({
      name: 'profile-city-picker',
      columns: {
        city: userProfiles.city,
      },
      pick: (_constraints, prng) => ({
        city: prng.pick(['Madurai', 'Coimbatore']),
      }),
    });

    const userFactory = defineFactory(users, {
      columns: {
        // 1:1 peer lookup regardless of FK direction (userProfiles holds userId)
        username: ({ related }) => related(userProfiles).handle,
      },
    });

    const orderFactory = defineFactory(orders, {
      columns: {
        totalCents: ({ children }) =>
          children(orderItems).reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
      },
      traits: {
        delivered: { status: 'delivered' },
        pending: { status: 'pending' },
      },
    });

    const orderItemFactory = defineFactory(orderItems, {
      columns: {
        quantity: ({ faker }) => faker.number.int({ min: 1, max: 4 }),
        unitPriceCents: ({ related }) => related(products).priceCents,
        // Multi-hop ancestor traversal: orderItems -> orders -> users -> organizations
        currency: ({ related }) => related(organizations).currency,
      },
    });

    const thulir = createThulir({
      schema,
      referenceDate: '2025-01-01T00:00:00.000Z',
      datasets: [orgGeoDataset, profileCityDataset],
      matchers: [
        {
          name: 'cents',
          match: /Cents$/,
          generate: ({ faker }) => faker.number.int({ min: 500, max: 5_000 }),
        },
        {
          name: 'password-hash',
          match: 'passwordHash',
          generate: async () => {
            await Promise.resolve();
            return 'argon2id$seeded';
          },
        },
      ],
      factories: [userFactory, orderFactory, orderItemFactory],
    });

    const plan = thulir.createPlan(db, { seed: 'phase2-e2e' });

    const india = plan.upsert(
      countries,
      { code: 'IN', name: 'India', currency: 'INR' },
      { on: countries.code },
    );
    plan.upsert(
      countries,
      { code: 'US', name: 'United States', currency: 'USD' },
      { on: countries.code },
    );

    // Constrain orgGeoDataset via bound FK (countryCode: india -> code: 'IN')
    const inOrg = plan.add(organizations, {
      name: 'Thulir Labs',
      countryCode: india,
    });

    // Constrain orgGeoDataset via static literal override (countryCode: 'US')
    const usOrg = plan.add(organizations, {
      name: 'Bay Systems',
      countryCode: 'US',
    });

    const alice = plan.add(userFactory, { orgId: inOrg, firstName: 'Ananya', lastName: 'Rao' });
    const aliceProfile = plan.add(userProfiles, { userId: alice, handle: 'ananya_rao' });

    const p1 = plan.add(products, { orgId: inOrg, priceCents: 1200 });
    const p2 = plan.add(products, { orgId: inOrg, priceCents: 2500 });

    const deliveredOrder = plan.add(orderFactory.traits.delivered, { userId: alice });
    const item1 = plan.add(orderItemFactory, {
      orderId: deliveredOrder,
      productId: p1,
      quantity: 2,
    });
    const item2 = plan.add(orderItemFactory, {
      orderId: deliveredOrder,
      productId: p2,
      quantity: 3,
    });

    const pendingOrder = plan.add(orderFactory.traits.pending, { userId: alice });

    const seeded = await plan.push({ mode: 'reset', target: 'local' });

    // Async dataset loader was cached and called only once across both organizations
    expect(loaderCalls).toBe(1);

    // Dataset alignment via bound FK (IN) and static override (US)
    const seededInOrg = seeded.get(inOrg);
    expect(seededInOrg.countryCode).toBe('IN');
    expect(['Chennai', 'Bengaluru']).toContain(seededInOrg.city);
    expect(seededInOrg.timezone).toBe('Asia/Kolkata');
    expect(seededInOrg.currency).toBe('INR');
    expect(seededInOrg.slug).toBe('thulir-labs');

    const seededUsOrg = seeded.get(usOrg);
    expect(seededUsOrg.city).toBe('San Francisco');
    expect(seededUsOrg.timezone).toBe('America/Los_Angeles');
    expect(seededUsOrg.currency).toBe('USD');

    // Separate table-bound dataset picker on userProfiles.city did not conflict with organizations.city
    expect(['Madurai', 'Coimbatore']).toContain(seeded.get(aliceProfile).city);

    // 1:1 peer lookup + coherent email + matcher passwordHash + coherent updatedAt >= createdAt
    const seededAlice = seeded.get(alice);
    expect(seededAlice.username).toBe('ananya_rao');
    expect(seededAlice.email).toMatch(/^ananya\.rao@/);
    expect(seededAlice.passwordHash).toBe('argon2id$seeded');
    expect(seededAlice.deletedAt).toBeNull();
    expect(seededAlice.updatedAt.getTime()).toBeGreaterThanOrEqual(seededAlice.createdAt.getTime());

    // Multi-hop related(organizations).currency & direct related(products).priceCents
    expect(seeded.get(item1)).toMatchObject({ unitPriceCents: 1200, currency: 'INR' });
    expect(seeded.get(item2)).toMatchObject({ unitPriceCents: 2500, currency: 'INR' });

    // Child-to-parent aggregate computed in memory before SQL INSERT (zero UPDATEs!)
    const seededDelivered = seeded.get(deliveredOrder);
    expect(seededDelivered.totalCents).toBe(2 * 1200 + 3 * 2500);
    expect(seededDelivered.shippedAt).toBeInstanceOf(Date);
    expect(seeded.get(pendingOrder).totalCents).toBe(0);
    expect(seeded.get(pendingOrder).shippedAt).toBeNull();

    const updateStatements = executedStatements.filter((s) => /^update\b/i.test(s.trim()));
    expect(updateStatements).toHaveLength(0);

    // Verify thulir.inspect() reflects exact precedence
    const report = thulir.inspect();
    const orgReport = report.tables.find((t) => t.table === 'organizations');
    const orgCols = new Map((orgReport?.columns ?? []).map((c) => [c.column, c]));
    expect(orgCols.get('city')?.source).toBe('dataset');
    expect(orgCols.get('slug')?.source).toBe('heuristic');
    expect(orgCols.get('gstin')).toMatchObject({ source: 'sql_fallback', confidence: 'low' });

    const prodReport = report.tables.find((t) => t.table === 'products');
    const prodCols = new Map((prodReport?.columns ?? []).map((c) => [c.column, c]));
    expect(prodCols.get('priceCents')?.source).toBe('matcher');
  });

  it('backfills serial-PK deferredUpdates via batched UPDATE when parent/child columns read DB-assigned autoIncrement PKs', async () => {
    const { db, executedStatements } = createTestSqliteDb();

    const serialOrderFactory = defineFactory(serialOrders, {
      columns: {
        itemSummary: ({ children }) =>
          children(serialOrderItems)
            .map((item) => item.code)
            .join(','),
      },
    });

    const serialItemFactory = defineFactory(serialOrderItems, {
      columns: {
        code: ({ related, index }) => `ORD-${related(serialOrders).id}-ITEM-${index + 1}`,
      },
    });

    const thulir = createThulir({
      schema,
      factories: [serialOrderFactory, serialItemFactory],
    });

    const plan = thulir.createPlan(db, { seed: 'serial-deferred' });
    const o1 = plan.add(serialOrderFactory);
    const items = plan.addMany(serialItemFactory, 2, { orderId: o1 });

    const seeded = await plan.push({ mode: 'reset', target: 'local' });

    const matOrder = seeded.get(o1);
    const [matItem1, matItem2] = seeded.get(items);

    expect(matOrder.id).toBeTypeOf('number');
    expect(matItem1?.code).toBe(`ORD-${matOrder.id}-ITEM-1`);
    expect(matItem2?.code).toBe(`ORD-${matOrder.id}-ITEM-2`);
    expect(matOrder.itemSummary).toBe(`ORD-${matOrder.id}-ITEM-1,ORD-${matOrder.id}-ITEM-2`);

    // Verify the database itself was updated via updateBatch
    const dbOrders = await db.select().from(serialOrders);
    const dbItems = await db.select().from(serialOrderItems);
    expect(dbOrders).toEqual([
      {
        id: matOrder.id,
        itemSummary: `ORD-${matOrder.id}-ITEM-1,ORD-${matOrder.id}-ITEM-2`,
      },
    ]);
    expect(dbItems.map((i) => i.code)).toEqual([
      `ORD-${matOrder.id}-ITEM-1`,
      `ORD-${matOrder.id}-ITEM-2`,
    ]);

    const updateStatements = executedStatements.filter((s) => /^update\b/i.test(s.trim()));
    expect(updateStatements.length).toBeGreaterThan(0);
  });
});
