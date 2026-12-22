import { readFileSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/d1';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import * as schema from './db/schema.ts';
import { runScenario } from './seed/index.ts';
import { localDevScenario } from './seed/scenario.ts';

const root = path.resolve(import.meta.dirname, '..');
let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;

beforeAll(async () => {
  proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: path.join(root, 'wrangler.jsonc'),
    persist: false,
    // Never reach a deployed database from tests
    remoteBindings: false,
  });
  const ddl = readFileSync(path.join(root, 'drizzle/0000_init.sql'), 'utf8');
  for (const statement of ddl.split(';').map((s) => s.trim())) {
    if (statement) await proxy.env.DB.prepare(statement).run();
  }
}, 30_000);

afterAll(async () => {
  await proxy?.dispose();
});

it('seeds a real local D1 database running in workerd', async () => {
  const db = drizzle(proxy.env.DB, { schema });
  const first = await runScenario(db, localDevScenario, { mode: 'reset' });
  expect(first.summary.totalRows).toBe(46);
  const users = await db.select().from(schema.users);

  const again = await runScenario(db, localDevScenario, { mode: 'skipExisting' });
  expect(again.summary.tables.find((t) => t.tableName === 'users')).toMatchObject({
    inserted: 0,
    skipped: 13,
  });
  expect(await db.select().from(schema.users)).toEqual(users);
}, 30_000);
