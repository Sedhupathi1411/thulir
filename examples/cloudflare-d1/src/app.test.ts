import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vitest';
import * as schema from './db/schema.ts';
import worker from './index.ts';
import { runScenario } from './seed/index.ts';
import { localDevScenario } from './seed/scenario.ts';

const INIT_SQL = readFileSync(
  path.resolve(import.meta.dirname, '../drizzle/0000_init.sql'),
  'utf8',
);

/**
 * Lightweight D1Database harness backed by real `node:sqlite` that enforces
 * Cloudflare D1's real constraints:
 * 1. Maximum 100 bound SQL parameters per statement
 * 2. Refuses SQL `BEGIN TRANSACTION` (just like real D1!)
 */
function createLocalD1Harness() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys = ON;\n${INIT_SQL}`);

  let maxObservedParams = 0;

  const makeStatement = (sqlStr: string, boundParams: unknown[] = []) => {
    const assertD1Constraints = () => {
      if (/^\s*(begin|commit|rollback|savepoint)\b/i.test(sqlStr)) {
        throw new Error('D1 does not support SQL BEGIN/COMMIT/SAVEPOINT statements');
      }
      if (boundParams.length > 100) {
        throw new Error(`D1_ERROR: too many SQL variables (${boundParams.length} > 100 maxParams)`);
      }
      if (boundParams.length > maxObservedParams) {
        maxObservedParams = boundParams.length;
      }
    };

    const castParams = () => boundParams as (string | number | Uint8Array | null)[];

    return {
      bind(...values: unknown[]) {
        return makeStatement(sqlStr, values);
      },
      async run() {
        assertD1Constraints();
        const res = sqlite.prepare(sqlStr).run(...castParams());
        return { success: true, results: [], meta: { changes: res.changes } };
      },
      async all() {
        assertD1Constraints();
        const rows = sqlite.prepare(sqlStr).all(...castParams());
        return { success: true, results: rows, meta: {} };
      },
      async raw() {
        assertD1Constraints();
        const stmt = sqlite.prepare(sqlStr);
        stmt.setReturnArrays(true);
        return stmt.all(...castParams());
      },
      async first() {
        assertD1Constraints();
        return sqlite.prepare(sqlStr).get(...castParams()) ?? null;
      },
    };
  };

  const d1 = {
    prepare: (sqlStr: string) => makeStatement(sqlStr),
    batch: async (stmts: { all(): Promise<unknown> }[]) => Promise.all(stmts.map((s) => s.all())),
    exec: async (sqlStr: string) => {
      sqlite.exec(sqlStr);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { d1, getMaxObservedParams: () => maxObservedParams };
}

describe('examples/cloudflare-d1 (real drizzle-orm/d1 + D1 100-param & non-tx guardrails)', () => {
  it('seeds via drizzle-orm/d1 within D1 100-param limit and serves Worker routes', async () => {
    const { d1, getMaxObservedParams } = createLocalD1Harness();
    const db = drizzle(d1, { schema });

    const seeded = await runScenario(db, localDevScenario, { mode: 'reset', target: 'local' });
    expect(seeded.summary.totalRows).toBe(46);
    expect(getMaxObservedParams()).toBeGreaterThan(0);
    expect(getMaxObservedParams()).toBeLessThanOrEqual(100);

    // Call the actual Hono Worker endpoints
    const orgsRes = await worker.fetch(new Request('http://localhost/orgs'), { DB: d1 });
    expect(orgsRes.status).toBe(200);
    const { organizations } = (await orgsRes.json()) as {
      organizations: { id: string; slug: string }[];
    };
    expect(organizations).toHaveLength(4);

    const acme = organizations.find((o) => o.slug === 'acme');
    expect(acme).toBeDefined();

    const tasksRes = await worker.fetch(new Request(`http://localhost/orgs/${acme?.id}/tasks`), {
      DB: d1,
    });
    const { tasks } = (await tasksRes.json()) as { tasks: unknown[] };
    expect(tasks).toHaveLength(3);

    // Without SEED_TARGET (any deployed environment) the seed route does not exist
    const blocked = await worker.fetch(
      new Request('http://localhost/admin/seed?mode=reset', { method: 'POST' }),
      { DB: d1 },
    );
    expect(blocked.status).toBe(404);

    // Re-running with skipExisting via the Worker endpoint preserves existing rows idempotently
    const skipRes = await worker.fetch(
      new Request('http://localhost/admin/seed?mode=skipExisting', { method: 'POST' }),
      { DB: d1, SEED_TARGET: 'local' },
    );
    expect(skipRes.status).toBe(200);
    const { summary } = (await skipRes.json()) as {
      summary: { tables: { tableName: string; inserted: number; skipped: number }[] };
    };
    expect(summary.tables.find((t) => t.tableName === 'users')).toMatchObject({
      inserted: 0,
      skipped: 13,
    });
  });
});
