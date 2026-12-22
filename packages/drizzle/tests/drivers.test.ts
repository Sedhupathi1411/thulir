import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@libsql/client';
import BetterSqlite3 from 'better-sqlite3';
import { drizzle as drizzleBetterSqlite } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzleLibsql } from 'drizzle-orm/libsql';
import * as pg from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import * as sqlite from 'drizzle-orm/sqlite-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createThulir } from '../src/index.ts';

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
  readonly interactiveTx: boolean;
  open(): Promise<Driver>;
}[] = [
  {
    name: 'PGlite',
    dialect: 'pg',
    interactiveTx: true,
    async open() {
      const client = new PGlite();
      for (const ddl of PG_DDL) await client.exec(ddl);
      return {
        db: drizzlePglite(client),
        query: async (sql) => (await client.query<Record<string, unknown>>(sql)).rows,
        close: () => client.close(),
      };
    },
  },
  {
    name: 'better-sqlite3',
    dialect: 'sqlite',
    // Its transactions are synchronous, so withTestPlan is not supported yet
    interactiveTx: false,
    async open() {
      const client = new BetterSqlite3(':memory:');
      client.pragma('foreign_keys = ON');
      for (const ddl of SQLITE_DDL) client.exec(ddl);
      return {
        db: drizzleBetterSqlite(client),
        query: async (sql) => client.prepare(sql).all() as Record<string, unknown>[],
        close: async () => void client.close(),
      };
    },
  },
  {
    name: 'libSQL',
    dialect: 'sqlite',
    interactiveTx: true,
    async open() {
      // A file, because libSQL opens a separate connection for each transaction
      const dir = mkdtempSync(path.join(tmpdir(), 'thulir-libsql-'));
      const client = createClient({ url: `file:${path.join(dir, 'test.db')}` });
      for (const ddl of SQLITE_DDL) await client.execute(ddl);
      return {
        db: drizzleLibsql(client),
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

describe.each(drivers)('real driver: $name', ({ dialect, interactiveTx, open }) => {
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

  it.runIf(interactiveTx)('withTestPlan rolls everything back', async () => {
    await thulir.runScenario(driver.db, scenario, { mode: 'reset' });
    // A separate seed: the default one would regenerate the emails seeded above
    await thulir.withTestPlan(driver.db, { seed: 'rollback' }, async (_tx, plan) => {
      const member = plan.add(members);
      const seeded = await plan.push();
      expect(seeded.get(member).orgId).toBeGreaterThan(0);
    });
    expect(await count('orgs')).toBe(1);
    expect(await count('members')).toBe(5);
  });
});

it('upsert leaves an existing nullable self-reference alone', async () => {
  const staff = pg.pgTable('staff', {
    id: pg.serial('id').primaryKey(),
    code: pg.text('code').notNull().unique(),
    bossId: pg.integer('boss_id').references((): pg.AnyPgColumn => staff.id),
    title: pg.text('title').notNull(),
  });
  const client = new PGlite();
  await client.exec(`
    CREATE TABLE staff (id SERIAL PRIMARY KEY, code TEXT NOT NULL UNIQUE, boss_id INT REFERENCES staff(id), title TEXT NOT NULL);
    INSERT INTO staff (code, boss_id, title) VALUES ('boss', NULL, 'Boss'), ('worker', 1, 'Old title');
  `);
  const db = drizzlePglite(client);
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
  await client.close();
});
