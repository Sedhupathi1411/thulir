import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { createClient } from '@libsql/client';
import BetterSqlite3 from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle as drizzleBetterSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzleLibsql } from 'drizzle-orm/libsql';
import * as pg from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import * as sqlite from 'drizzle-orm/sqlite-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createThulir } from '../src/index.ts';
import { DRIZZLE_MAJOR } from './drizzle-version.ts';

/**
 * Runs the same behaviour against real database engines instead of proxy or mock sessions.
 * Schemas use DB-assigned integer keys so parent ids must round-trip through RETURNING.
 */
const sqliteOrgs = sqlite.sqliteTable('orgs', {
  id: sqlite.integer('id').primaryKey({ autoIncrement: true }),
  slug: sqlite.text('slug').notNull().unique(),
  name: sqlite.text('name').notNull(),
});
const sqliteMembers = sqlite.sqliteTable('members', {
  id: sqlite.integer('id').primaryKey({ autoIncrement: true }),
  orgId: sqlite
    .integer('org_id')
    .notNull()
    .references(() => sqliteOrgs.id),
  email: sqlite.text('email').notNull().unique(),
});
const SQLITE_DDL = [
  'CREATE TABLE orgs (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL)',
  'CREATE TABLE members (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL REFERENCES orgs(id), email TEXT NOT NULL UNIQUE)',
];

const pgOrgs = pg.pgTable('orgs', {
  id: pg.serial('id').primaryKey(),
  slug: pg.text('slug').notNull().unique(),
  name: pg.text('name').notNull(),
});
const pgMembers = pg.pgTable('members', {
  id: pg.serial('id').primaryKey(),
  orgId: pg
    .integer('org_id')
    .notNull()
    .references(() => pgOrgs.id),
  email: pg.text('email').notNull().unique(),
});
const PG_DDL = [
  'CREATE TABLE orgs (id SERIAL PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL)',
  'CREATE TABLE members (id SERIAL PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id), email TEXT NOT NULL UNIQUE)',
];

interface Driver {
  readonly db: unknown;
  query(sql: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

const drivers: {
  readonly name: string;
  readonly dialect: 'pg' | 'sqlite';
  open(): Promise<Driver>;
}[] = [
  {
    name: 'PGlite',
    dialect: 'pg',
    async open() {
      const client = new PGlite();
      for (const ddl of PG_DDL) await client.exec(ddl);
      return {
        db: drizzlePglite({ client }),
        query: async (sql) => (await client.query<Record<string, unknown>>(sql)).rows,
        close: () => client.close(),
      };
    },
  },
  {
    name: 'better-sqlite3',
    dialect: 'sqlite',
    async open() {
      const client = new BetterSqlite3(':memory:');
      client.pragma('foreign_keys = ON');
      for (const ddl of SQLITE_DDL) client.exec(ddl);
      return {
        db: drizzleBetterSqlite({ client }),
        query: async (sql) => client.prepare(sql).all() as Record<string, unknown>[],
        close: async () => void client.close(),
      };
    },
  },
  {
    name: 'libSQL',
    dialect: 'sqlite',
    async open() {
      // A file, because libSQL opens a separate connection for each transaction
      const dir = mkdtempSync(path.join(tmpdir(), 'thulir-libsql-'));
      const client = createClient({ url: `file:${path.join(dir, 'test.db')}` });
      for (const ddl of SQLITE_DDL) await client.execute(ddl);
      return {
        db: drizzleLibsql({ client }),
        query: async (sql) =>
          (await client.execute(sql)).rows.map((row) => ({ ...row }) as Record<string, unknown>),
        close: async () => {
          client.close();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
  },
];

describe.each(drivers)('real driver: $name', ({ dialect, open }) => {
  const orgs = (dialect === 'pg' ? pgOrgs : sqliteOrgs) as typeof pgOrgs;
  const members = (dialect === 'pg' ? pgMembers : sqliteMembers) as typeof pgMembers;
  const thulir = createThulir({ schema: { orgs, members }, seed: 'drivers-v1' });
  const scenario = thulir.defineScenario('drivers', (plan) => {
    const acme = plan.add(orgs, { slug: 'acme' });
    plan.addMany(members, 5, { orgId: acme });
  });

  let driver: Driver;
  const snapshot = () =>
    driver.query(
      'SELECT o.slug, o.name, m.email FROM members m JOIN orgs o ON o.id = m.org_id ORDER BY m.email',
    );
  const count = async (table: string) =>
    Number((await driver.query(`SELECT count(*) AS n FROM ${table}`))[0]?.n);

  beforeAll(async () => {
    driver = await open();
  });
  afterAll(async () => {
    await driver?.close();
  });

  it('reset seeds linked rows and is repeatable', async () => {
    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    const first = await snapshot();
    expect(first).toHaveLength(5);

    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    expect(await snapshot()).toEqual(first);
  });

  it('skipExisting keeps manual edits and links new rows to existing parents', async () => {
    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    await driver.query("UPDATE orgs SET name = 'Edited by QA' WHERE slug = 'acme' RETURNING id");

    const grown = thulir.defineScenario('drivers', (plan) => {
      const acme = plan.add(orgs, { slug: 'acme' });
      plan.addMany(members, 7, { orgId: acme });
    });
    const result = await thulir.runScenario(driver.db, grown, { mode: 'skipExisting' });

    expect(result.summary.tables.find((t) => t.tableName === 'members')).toMatchObject({
      inserted: 2,
      skipped: 5,
    });
    const rows = await snapshot();
    expect(rows).toHaveLength(7);
    expect(rows.every((row) => row.name === 'Edited by QA')).toBe(true);
  });

  it('upsert updates only the columns passed and keeps the primary key', async () => {
    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    await driver.query("UPDATE orgs SET name = 'Handwritten' WHERE slug = 'acme' RETURNING id");
    const [before] = await driver.query("SELECT id, name FROM orgs WHERE slug = 'acme'");

    const plan = thulir.createPlan(driver.db);
    const existing = plan.upsert(orgs, { slug: 'acme' } as never, { on: orgs.slug });
    const created = plan.upsert(orgs, { slug: 'new-org', name: 'New' }, { on: orgs.slug });
    const child = plan.add(members, { orgId: existing, email: 'linked@example.com' });
    const seeded = await plan.push();

    expect(await driver.query("SELECT id, name FROM orgs WHERE slug = 'acme'")).toEqual([before]);
    expect(seeded.get(existing)).toMatchObject({ id: before?.id, name: 'Handwritten' });
    expect(seeded.get(child).orgId).toBe(before?.id);
    expect(seeded.get(created).id).not.toBe(before?.id);

    const rename = thulir.createPlan(driver.db);
    rename.upsert(orgs, { id: 999, slug: 'acme', name: 'Renamed' }, { on: orgs.slug });
    await rename.push();
    expect(await driver.query("SELECT id, name FROM orgs WHERE slug = 'acme'")).toEqual([
      { id: before?.id, name: 'Renamed' },
    ]);
  });

  it('a failed reset leaves the previous data in place', async () => {
    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    const before = await snapshot();

    const broken = thulir.defineScenario('broken', (plan) => {
      plan.add(orgs, { slug: 'other' });
      plan.add(members, { orgId: 424_242, email: 'orphan@example.com' });
    });
    await expect(thulir.runScenario(driver.db, broken, { mode: 'reset' })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });

  it('withTestPlan rolls back on success and failure, on top of seeded data', async () => {
    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    const before = await snapshot();

    // No seed passed: the default must not regenerate the unique emails seeded above
    const orgId = await thulir.withTestPlan(driver.db, async (tx, plan) => {
      const added = plan.addMany(members, 5);
      const seeded = await plan.push();
      const rows = await (tx as { select(): { from(t: unknown): Promise<unknown[]> } })
        .select()
        .from(members);
      expect(rows).toHaveLength(10);
      return seeded.get(added)[0]?.orgId;
    });
    expect(orgId).toBeGreaterThan(0);
    expect(await snapshot()).toEqual(before);

    await expect(
      thulir.withTestPlan(driver.db, async (_tx, plan) => {
        plan.add(members);
        await plan.push();
        throw new Error('assertion failed');
      }),
    ).rejects.toThrow('assertion failed');
    expect(await snapshot()).toEqual(before);
    expect(await count('orgs')).toBe(1);
  });
});

// Starting PGlite is slow, so the tests below share one; each uses its own tables
let sharedPg: PGlite;
beforeAll(async () => {
  sharedPg = new PGlite({ extensions: { vector } });
  await sharedPg.waitReady;
});
afterAll(() => sharedPg.close());

it('upsert leaves an existing nullable self-reference alone', async () => {
  const staff = pg.pgTable('staff', {
    id: pg.serial('id').primaryKey(),
    code: pg.text('code').notNull().unique(),
    bossId: pg.integer('boss_id').references((): pg.AnyPgColumn => staff.id),
    title: pg.text('title').notNull(),
  });
  await sharedPg.exec(`
    CREATE TABLE staff (id SERIAL PRIMARY KEY, code TEXT NOT NULL UNIQUE, boss_id INT REFERENCES staff(id), title TEXT NOT NULL);
    INSERT INTO staff (code, boss_id, title) VALUES ('boss', NULL, 'Boss'), ('worker', 1, 'Old title');
  `);
  const db = drizzlePglite({ client: sharedPg });
  const plan = createThulir({ schema: { staff } }).createPlan(db);
  plan.upsert(staff, { code: 'worker', title: 'New title' }, { on: staff.code });
  const lead = plan.upsert(staff, { code: 'lead', title: 'Lead' }, { on: staff.code });
  plan.upsert(staff, { code: 'junior', title: 'Junior', bossId: lead }, { on: staff.code });
  await plan.push();

  const rows = await db.select().from(staff).orderBy(staff.id);
  const leadId = rows.find((r) => r.code === 'lead')?.id;
  expect(new Map(rows.map((r) => [r.code, [r.bossId, r.title]]))).toEqual(
    new Map([
      ['boss', [null, 'Boss']],
      ['worker', [1, 'New title']],
      ['lead', [null, 'Lead']],
      ['junior', [leadId, 'Junior']],
    ]),
  );
});

it('withTestPlan explains overlapping tests on one better-sqlite3 connection', async () => {
  const client = new BetterSqlite3(':memory:');
  for (const ddl of SQLITE_DDL) client.exec(ddl);
  const db = drizzleBetterSqlite({ client });
  const thulir = createThulir({ schema: { orgs: sqliteOrgs, members: sqliteMembers } });
  const first = thulir.withTestPlan(db, async (_tx, plan) => {
    plan.add(sqliteOrgs);
    await plan.push();
  });
  await expect(thulir.withTestPlan(db, async () => {})).rejects.toThrow(/already in a transaction/);
  await first;
  expect(client.inTransaction).toBe(false);
  client.close();
});

it.each(['SQLiteD1Session', 'NeonHttpSession', 'SQLiteDOSession'])(
  'withTestPlan refuses %s, which cannot roll back',
  async (kind) => {
    const db = {
      session: { constructor: { [Symbol.for('drizzle:entityKind')]: kind } },
      transaction: () => expect.unreachable(),
    };
    const thulir = createThulir({ schema: { orgs: sqliteOrgs } });
    await expect(thulir.withTestPlan(db, async () => {})).rejects.toThrow(
      /interactive transactions/,
    );
  },
);

// Drizzle 1.x replaced this db option with per-table casing, which column names already include
it.skipIf(DRIZZLE_MAJOR >= 1)("upsert and skipExisting follow the db's casing option", async () => {
  const people = pg.pgTable('people', {
    id: pg.serial().primaryKey(),
    loginName: pg.text().notNull().unique(),
    displayName: pg.text().notNull(),
  });
  await sharedPg.exec(
    'CREATE TABLE people (id SERIAL PRIMARY KEY, login_name TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL)',
  );
  const db = drizzlePglite({ client: sharedPg, casing: 'snake_case' });
  const thulir = createThulir({ schema: { people } });
  for (const displayName of ['First', 'Second']) {
    const plan = thulir.createPlan(db);
    plan.upsert(people, { loginName: 'ada', displayName }, { on: people.loginName });
    await plan.push();
  }
  expect(await db.select().from(people)).toEqual([
    { id: 1, loginName: 'ada', displayName: 'Second' },
  ]);
  const again = thulir.createPlan(db);
  again.add(people, { loginName: 'ada' });
  expect((await again.push({ mode: 'skipExisting' })).summary.tables[0]?.skipped).toBe(1);
});

it('seeds same-named tables in two Postgres schemas', async () => {
  const auth = pg.pgSchema('auth');
  const authUsers = auth.table('users', {
    id: pg.uuid('id').primaryKey(),
    email: pg.text('email').notNull().unique(),
  });
  const users = pg.pgTable('users', {
    id: pg.serial('id').primaryKey(),
    authId: pg
      .uuid('auth_id')
      .notNull()
      .references(() => authUsers.id),
    nickname: pg.text('nickname').notNull(),
    tags: pg.text('tags').array().notNull(),
  });
  await sharedPg.exec(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE);
    CREATE TABLE users (id SERIAL PRIMARY KEY, auth_id UUID NOT NULL REFERENCES auth.users(id), nickname TEXT NOT NULL, tags TEXT[] NOT NULL);
  `);
  const db = drizzlePglite({ client: sharedPg });
  const thulir = createThulir({ schema: { authUsers, users } });
  const scenario = thulir.defineScenario('two-schemas', (plan) => {
    plan.forEach(plan.addMany(authUsers, 3), () => {
      plan.add(users);
    });
  });
  for (let run = 0; run < 2; run++) {
    await thulir.runScenario(db, scenario, { mode: 'reset' });
    expect(await db.select().from(authUsers)).toHaveLength(3);
    expect(await db.select().from(users)).toHaveLength(3);
  }
  const plan = thulir.createPlan(db);
  const [row] = await db.select().from(authUsers);
  plan.upsert(authUsers, { id: row?.id ?? '', email: 'new@example.com' }, { on: authUsers.id });
  await plan.push();
  expect((await db.select().from(authUsers)).map((u) => u.email)).toContain('new@example.com');

  // The parent table may live outside the schema you pass in (e.g. Supabase's auth.users)
  const withoutAuth = createThulir({ schema: { users } });
  const alone = withoutAuth.createPlan(db);
  alone.add(users, { authId: row?.id ?? '' });
  await alone.push();
  expect(await db.select().from(users)).toHaveLength(4);
});

it('generates values Postgres accepts for common column types', async () => {
  const mood = pg.pgEnum('mood', ['happy', 'sad']);
  const samples = pg.pgTable(
    'samples',
    {
      id: pg.uuid('id').primaryKey().defaultRandom(),
      mood: mood('mood').notNull(),
      moods: mood('moods').array().notNull(),
      tags: pg.text('tags').array().notNull(),
      small: pg.smallint('small').notNull(),
      big: pg.bigint('big', { mode: 'number' }).notNull(),
      price: pg.numeric('price', { precision: 8, scale: 2 }).notNull(),
      ratio: pg.doublePrecision('ratio').notNull(),
      active: pg.boolean('active').notNull(),
      data: pg.jsonb('data').notNull(),
      code: pg.varchar('code', { length: 6 }).notNull(),
      seenAt: pg.timestamp('seen_at', { withTimezone: true }).notNull(),
      seenText: pg.timestamp('seen_text', { mode: 'string' }).notNull(),
      day: pg.date('day').notNull(),
      dayDate: pg.date('day_date', { mode: 'date' }).notNull(),
      clock: pg.time('clock').notNull(),
      level: pg.integer('level').notNull(),
    },
    (t) => [pg.check('level_range', sql`${t.level} BETWEEN 1 AND 3`)],
  );
  await sharedPg.exec(`
    CREATE TYPE mood AS ENUM ('happy', 'sad');
    CREATE TABLE samples (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), mood mood NOT NULL, moods mood[] NOT NULL,
      tags TEXT[] NOT NULL, small SMALLINT NOT NULL, big BIGINT NOT NULL, price NUMERIC(8,2) NOT NULL,
      ratio DOUBLE PRECISION NOT NULL, active BOOLEAN NOT NULL, data JSONB NOT NULL, code VARCHAR(6) NOT NULL,
      seen_at TIMESTAMPTZ NOT NULL, seen_text TIMESTAMP NOT NULL, day DATE NOT NULL, day_date DATE NOT NULL,
      clock TIME NOT NULL, level INT NOT NULL CHECK (level BETWEEN 1 AND 3));
  `);
  const db = drizzlePglite({ client: sharedPg });
  const plan = createThulir({ schema: { samples } }).createPlan(db);
  const rows = plan.addMany(samples, 25);
  const seeded = await plan.push();
  expect(seeded.get(rows)[0]?.seenAt).toBeInstanceOf(Date);
  const stored = await db.select().from(samples);
  expect(stored).toHaveLength(25);
  expect(stored.every((r) => Array.isArray(r.tags) && Array.isArray(r.moods))).toBe(true);
});

it('fills pgvector columns with vectors Postgres accepts and can compare', async () => {
  const docs = pg.pgTable('docs', {
    id: pg.serial('id').primaryKey(),
    embedding: pg.vector('embedding', { dimensions: 384 }).notNull(),
    half: pg.halfvec('half', { dimensions: 8 }).notNull(),
  });
  await sharedPg.exec(
    'CREATE EXTENSION vector; CREATE TABLE docs (id SERIAL PRIMARY KEY, embedding vector(384) NOT NULL, half halfvec(8) NOT NULL)',
  );
  const plan = createThulir({ schema: { docs } }).createPlan(drizzlePglite({ client: sharedPg }));
  plan.addMany(docs, 10);
  await plan.push();
  const { rows } = await sharedPg.query<{ norm: number; distinct: number }>(
    'SELECT min(vector_norm(embedding)) AS norm, count(DISTINCT embedding::text)::int AS distinct FROM docs',
  );
  expect(rows[0]?.norm).toBeCloseTo(1, 3);
  expect(rows[0]?.distinct).toBe(10);
});
