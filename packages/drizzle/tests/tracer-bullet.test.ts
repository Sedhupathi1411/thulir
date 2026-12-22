import { DatabaseSync } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { describe, expect, it } from 'vitest';
import { createThulir, defineFactory } from '../src/index.ts';

const plans = sqliteTable('plans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  priceCents: integer('price_cents').notNull(),
});

const countries = sqliteTable('countries', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  currency: text('currency').notNull(),
});

const organizations = sqliteTable('organizations', {
  id: text('id').primaryKey(),
  planId: integer('plan_id')
    .notNull()
    .references(() => plans.id),
  countryCode: text('country_code')
    .notNull()
    .references(() => countries.code),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  orgId: text('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  email: text('email').notNull().unique(),
  role: text('role', { enum: ['admin', 'member'] })
    .notNull()
    .default('member'),
  status: text('status', { enum: ['active', 'suspended'] })
    .notNull()
    .default('active'),
  deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
});

const schema = { plans, countries, organizations, users };

function createInMemorySqliteDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      price_cents INTEGER NOT NULL
    );
    CREATE TABLE countries (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      currency TEXT NOT NULL
    );
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      plan_id INTEGER NOT NULL REFERENCES plans(id),
      country_code TEXT NOT NULL REFERENCES countries(code),
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'active',
      deleted_at INTEGER
    );
  `);

  const db = drizzle(
    async (sqlStr, params, method) => {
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

  return { db, sqlite };
}

describe('Phase 1 tracer bullet — real in-memory SQLite + Drizzle', () => {
  it('seeds multi-table FK graphs with autoIncrement PKs, upsertMany, factories & traits', async () => {
    const { db } = createInMemorySqliteDb();

    const userFactory = defineFactory(users, {
      matchBy: users.email,
      columns: {
        email: ({ faker }) => faker.internet.email().toLowerCase(),
        role: 'member',
        status: 'active',
      },
      traits: {
        admin: { role: 'admin' },
        suspended: { status: 'suspended' },
      },
    });

    const thulir = createThulir({
      schema,
      referenceDate: '2025-01-01T00:00:00.000Z',
      factories: [userFactory],
    });

    const plan = thulir.createPlan(db, { seed: 'tracer-v1' });

    const seededCountries = plan.upsertMany(
      countries,
      [
        { code: 'IN', name: 'India', currency: 'INR' },
        { code: 'US', name: 'United States', currency: 'USD' },
      ],
      { on: countries.code },
    );

    const proPlan = plan.upsert(
      plans,
      { slug: 'pro', name: 'Pro', priceCents: 2000 },
      { on: plans.slug },
    );

    const acme = plan.add(organizations, {
      slug: 'acme',
      name: 'Acme Corp',
      planId: proPlan,
      countryCode: 'US',
    });

    const admin = plan.add(userFactory.traits.admin, {
      orgId: acme,
      email: 'admin@acme.com',
    });
    const suspendedAdmin = plan.add(userFactory.traits.admin.traits.suspended, {
      orgId: acme,
    });
    const members = plan.addMany(userFactory, 3, { orgId: acme });

    const seeded = await plan.push({ mode: 'reset', target: 'local' });

    expect(seeded.get(seededCountries)).toHaveLength(2);
    expect(seeded.get(proPlan).id).toBeTypeOf('number');
    expect(seeded.get(acme).planId).toBe(seeded.get(proPlan).id);
    expect(seeded.get(acme).countryCode).toBe('US');
    expect(seeded.get(admin)).toMatchObject({
      orgId: seeded.get(acme).id,
      email: 'admin@acme.com',
      role: 'admin',
      status: 'active',
      deletedAt: null,
    });
    expect(seeded.get(suspendedAdmin)).toMatchObject({
      role: 'admin',
      status: 'suspended',
    });
    expect(seeded.get(members)).toHaveLength(3);

    const dbUsers = await db
      .select()
      .from(users)
      .where(eq(users.orgId, seeded.get(acme).id));
    expect(dbUsers).toHaveLength(5);
    expect(seeded.summary.totalRows).toBe(9);
  });

  it('produces byte-for-byte identical data across fresh DBs (local == staging) & repeated resets with dbLimits chunking', async () => {
    const { db: localDb } = createInMemorySqliteDb();
    const { db: stagingDb } = createInMemorySqliteDb();

    const thulir = createThulir({
      schema,
      referenceDate: '2025-01-01T00:00:00.000Z',
      // Force small SQL parameter chunks (12 params / 4-6 cols = 2 rows per INSERT)
      dbLimits: { maxParams: 12 },
    });

    const appScenario = thulir.defineScenario(
      'app',
      { seed: 'det-v1' },
      (plan, params: { usersCount: number } = { usersCount: 10 }) => {
        plan.upsert(
          countries,
          { code: 'IN', name: 'India', currency: 'INR' },
          { on: countries.code },
        );
        const free = plan.upsert(
          plans,
          { slug: 'free', name: 'Free', priceCents: 0 },
          { on: plans.slug },
        );
        const org = plan.add(organizations, {
          slug: 'demo',
          name: 'Demo',
          planId: free,
          countryCode: 'IN',
        });
        plan.addMany(users, params.usersCount, { orgId: org });
      },
    );

    const preset = appScenario.with({ usersCount: 10 }, { name: 'local-dev' });
    expect(preset.name).toBe('local-dev');

    // Local vs. Staging fresh DBs: 100% identical including auto-increment IDs
    await thulir.runScenario(localDb, preset, { mode: 'reset', target: 'local' });
    await thulir.runScenario(stagingDb, preset, { mode: 'reset', target: 'local' });

    const localOrgs = await localDb.select().from(organizations);
    const localUsers = await localDb.select().from(users);
    const stagingOrgs = await stagingDb.select().from(organizations);
    const stagingUsers = await stagingDb.select().from(users);

    expect(localUsers).toHaveLength(10);
    expect(stagingOrgs).toEqual(localOrgs);
    expect(stagingUsers).toEqual(localUsers);

    // Repeated reset on the same DB: all deterministic UUIDs, dates, and user rows remain identical
    await thulir.runScenario(localDb, preset, { mode: 'reset', target: 'local' });
    const resetOrgs = await localDb.select().from(organizations);
    const resetUsers = await localDb.select().from(users);
    expect(resetUsers).toEqual(localUsers);
    expect(resetOrgs[0]?.id).toBe(localOrgs[0]?.id);
    expect(resetOrgs[0]?.createdAt).toEqual(localOrgs[0]?.createdAt);
  });

  it('rolls back transactions cleanly in withTestPlan on both success and failure', async () => {
    const { db } = createInMemorySqliteDb();
    const thulir = createThulir({
      schema,
      referenceDate: '2025-01-01T00:00:00.000Z',
    });

    const returnedSlug = await thulir.withTestPlan(db, { seed: 'tx-pass' }, async (tx, plan) => {
      plan.upsert(countries, { code: 'US', name: 'US', currency: 'USD' }, { on: countries.code });
      const p = plan.upsert(plans, { slug: 'p1', name: 'P1', priceCents: 100 }, { on: plans.slug });
      const org = plan.add(organizations, { slug: 'ephemeral', planId: p, countryCode: 'US' });
      const seeded = await plan.push();

      const inTx = await tx.select().from(organizations);
      expect(inTx).toHaveLength(1);
      return seeded.get(org).slug;
    });

    expect(returnedSlug).toBe('ephemeral');
    expect(await db.select().from(organizations)).toHaveLength(0);
    expect(await db.select().from(plans)).toHaveLength(0);

    await expect(
      thulir.withTestPlan(db, { seed: 'tx-fail' }, async (_tx, plan) => {
        plan.upsert(countries, { code: 'GB', name: 'UK', currency: 'GBP' }, { on: countries.code });
        await plan.push();
        throw new Error('intentional assertion failure');
      }),
    ).rejects.toThrow('intentional assertion failure');

    expect(await db.select().from(countries)).toHaveLength(0);
  });

  it('supports dryRun without writing to the database', async () => {
    const { db } = createInMemorySqliteDb();
    const thulir = createThulir({ schema });

    const plan = thulir.createPlan(db, { seed: 'dry' });
    plan.upsertMany(countries, [{ code: 'JP', name: 'Japan', currency: 'JPY' }], {
      on: countries.code,
    });

    const res = await plan.push({ dryRun: true, showSamples: true });
    expect(res.summary.totalRows).toBe(1);
    expect(res.summary.tables[0]?.samples).toHaveLength(1);
    expect(await db.select().from(countries)).toHaveLength(0);
  });
});
