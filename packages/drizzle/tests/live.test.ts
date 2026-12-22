import { createClient } from '@libsql/client';
import { drizzle as drizzleLibsql } from 'drizzle-orm/libsql';
import * as pg from 'drizzle-orm/pg-core';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import * as sqlite from 'drizzle-orm/sqlite-core';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { createThulir, describeTarget } from '../src/index.ts';

/**
 * Smoke tests over the network. Each run creates its own uniquely named tables and drops only
 * those, so any database works. For cloud services, set the variables to their connection URLs;
 * docker-compose.yml next to this file provides local stand-ins.
 */
const run = `thulir_smoke_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const required = process.env.THULIR_REQUIRE_LIVE_DB === '1';

function liveUrl(name: string): string | undefined {
  const url = process.env[name];
  if (!url && required) throw new Error(`THULIR_REQUIRE_LIVE_DB is set but ${name} is missing`);
  return url;
}

const postgresTargets = [
  { name: 'Postgres, direct (Supabase)', url: liveUrl('THULIR_SUPABASE_URL'), suffix: 'direct' },
  {
    name: 'Postgres, transaction pooler (Supabase)',
    url: liveUrl('THULIR_SUPABASE_POOLER_URL'),
    suffix: 'pooler',
  },
];

describe.each(postgresTargets)('live: $name', ({ url, suffix }) => {
  it.skipIf(!url)(
    'resets, keeps edits with skipExisting, upserts and rolls back tests',
    async () => {
      const namespace = `${run}_${suffix}`;
      const schema = pg.pgSchema(namespace);
      const orgs = schema.table('orgs', {
        id: pg.uuid('id').primaryKey().defaultRandom(),
        slug: pg.text('slug').notNull().unique(),
        name: pg.text('name').notNull(),
        tags: pg.text('tags').array().notNull(),
      });
      const users = schema.table('users', {
        id: pg.serial('id').primaryKey(),
        orgId: pg
          .uuid('org_id')
          .notNull()
          .references(() => orgs.id),
        email: pg.text('email').notNull().unique(),
        createdAt: pg.timestamp('created_at', { withTimezone: true }).notNull(),
      });
      // Transaction poolers cannot keep prepared statements between queries
      const client = postgres(url as string, {
        prepare: suffix !== 'pooler',
        max: 3,
        onnotice: () => {},
      });
      await client.unsafe(`CREATE SCHEMA ${namespace}`);
      try {
        await client.unsafe(
          `CREATE TABLE ${namespace}.orgs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, tags TEXT[] NOT NULL)`,
        );
        await client.unsafe(
          `CREATE TABLE ${namespace}.users (id SERIAL PRIMARY KEY, org_id UUID NOT NULL REFERENCES ${namespace}.orgs(id), email TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL)`,
        );
        const db = drizzlePostgres({ client });
        await exercise(db, orgs, users);
      } finally {
        await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
        await client.end();
      }
    },
    60_000,
  );
});

describe('live: libSQL over HTTP (Turso)', () => {
  const url = liveUrl('THULIR_TURSO_URL');

  it.skipIf(!url)(
    'resets, keeps edits with skipExisting, upserts and rolls back tests',
    async () => {
      const orgs = sqlite.sqliteTable(`${run}_orgs`, {
        id: sqlite.text('id').primaryKey(),
        slug: sqlite.text('slug').notNull().unique(),
        name: sqlite.text('name').notNull(),
      });
      const users = sqlite.sqliteTable(`${run}_users`, {
        id: sqlite.integer('id').primaryKey({ autoIncrement: true }),
        orgId: sqlite
          .text('org_id')
          .notNull()
          .references(() => orgs.id),
        email: sqlite.text('email').notNull().unique(),
        createdAt: sqlite.integer('created_at', { mode: 'timestamp_ms' }).notNull(),
      });
      const client = createClient({
        url: url as string,
        authToken: process.env.THULIR_TURSO_TOKEN,
      });
      try {
        await client.batch([
          `CREATE TABLE ${run}_orgs (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL)`,
          `CREATE TABLE ${run}_users (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL REFERENCES ${run}_orgs(id), email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)`,
        ]);
        const db = drizzleLibsql({ client });
        await exercise(db, orgs as never, users as never);
      } finally {
        await client.batch([
          `DROP TABLE IF EXISTS ${run}_users`,
          `DROP TABLE IF EXISTS ${run}_orgs`,
        ]);
        client.close();
      }
    },
    60_000,
  );
});

type OrgsTable = pg.PgTable & { slug: pg.AnyPgColumn };

async function exercise(database: unknown, orgsTable: unknown, usersTable: unknown) {
  // Both dialects share this flow; the column names and builders used here are the same
  const db = database as ReturnType<typeof drizzlePostgres>;
  const orgs = orgsTable as OrgsTable;
  const users = usersTable as pg.PgTable;
  const thulir = createThulir({ schema: { orgs, users } });
  const values = (v: Record<string, unknown>) => v as never;
  const scenario = (userCount: number) =>
    thulir.defineScenario('live', (plan) => {
      const acme = plan.add(orgs, values({ slug: 'acme' }));
      plan.addMany(users, userCount, values({ orgId: acme }));
    });

  const target = describeTarget(db).address;
  expect(target).not.toContain('@');
  await thulir.runScenario(db, scenario(20), { mode: 'reset', target });
  const seeded = await db.select().from(users);
  await thulir.runScenario(db, scenario(20), { mode: 'reset', target });
  const emails = (rows: unknown[]) => rows.map((r) => (r as { email: string }).email).sort();
  expect(emails(await db.select().from(users))).toEqual(emails(seeded));

  await db.update(orgs).set(values({ name: 'Edited by QA' }));
  const grown = await thulir.runScenario(db, scenario(25), { mode: 'skipExisting' });
  expect(grown.summary.tables.map((t) => [t.inserted, t.skipped])).toEqual([
    [0, 1],
    [5, 20],
  ]);
  const plan = thulir.createPlan(db);
  plan.upsert(orgs, values({ slug: 'acme' }), { on: orgs.slug });
  await plan.push();
  expect(await db.select().from(orgs)).toMatchObject([{ slug: 'acme', name: 'Edited by QA' }]);

  await thulir.withTestPlan(db, async (tx, testPlan) => {
    testPlan.add(users);
    await testPlan.push();
    expect(await tx.select().from(users)).toHaveLength(26);
  });
  expect(await db.select().from(users)).toHaveLength(25);

  const broken = thulir.defineScenario('broken', (p) => {
    p.add(users, values({ orgId: '00000000-0000-4000-8000-000000000000' }));
  });
  await expect(thulir.runScenario(db, broken, { mode: 'reset', target })).rejects.toThrow();
  expect(await db.select().from(users)).toHaveLength(25);
}
