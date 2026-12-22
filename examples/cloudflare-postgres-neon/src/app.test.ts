import type { NeonQueryFunction } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { describeTarget } from 'thulir/drizzle';
import { describe, expect, it } from 'vitest';
import { createNeonHttpDb, createNeonPoolDb } from './db/index.ts';
import * as schema from './db/schema.ts';
import {
  inspect,
  localDevScenario,
  projectFactory,
  runScenario,
  withTestPlan,
} from './seed/index.ts';

// Deliberately not NEON_DATABASE_URL: this suite resets the database it connects to
const liveNeonUrl = process.env.THULIR_NEON_URL;
if (process.env.THULIR_REQUIRE_LIVE_DB && !liveNeonUrl) {
  throw new Error('THULIR_NEON_URL is required when THULIR_REQUIRE_LIVE_DB is set');
}
const useLocalProxy = process.env.NEON_LOCAL_PROXY === 'true';

/**
 * Minimal Neon HTTP client stub exercising the REAL `drizzle-orm/neon-http` `NeonHttpSession`
 * so we verify Thulir handles Neon HTTP's non-transactional session cleanly in default tests.
 */
function createInMemoryNeonHttpClient() {
  let projectSeq = 1;
  const workspacesBySlug = new Map<string, unknown[]>();
  const projectsBySlug = new Map<string, unknown[]>();

  const queryFn = async (sqlStr: string, params: unknown[] = []) => {
    if (/^delete\s+from\s+"workspaces"/i.test(sqlStr)) {
      workspacesBySlug.clear();
      return { rows: [] };
    }
    if (/^delete\s+from\s+"projects"/i.test(sqlStr)) {
      projectsBySlug.clear();
      return { rows: [] };
    }
    if (/^insert\s+into\s+"workspaces"/i.test(sqlStr)) {
      const isSkip = /on\s+conflict\s+do\s+nothing/i.test(sqlStr);
      const rows: unknown[][] = [];
      for (let i = 0; i < params.length; i += 4) {
        const slug = String(params[i + 1]);
        if (isSkip && workspacesBySlug.has(slug)) continue;
        const row = [params[i], params[i + 1], params[i + 2], params[i + 3]];
        workspacesBySlug.set(slug, row);
        rows.push(row);
      }
      return { rows };
    }
    if (/^insert\s+into\s+"projects"/i.test(sqlStr)) {
      const isSkip = /on\s+conflict\s+do\s+nothing/i.test(sqlStr);
      const rows: unknown[][] = [];
      for (let i = 0; i < params.length; i += 6) {
        const slug = String(params[i + 1]);
        if (isSkip && projectsBySlug.has(slug)) continue;
        const row = [
          projectSeq++,
          params[i],
          params[i + 1],
          params[i + 2],
          params[i + 3],
          params[i + 4],
          params[i + 5],
        ];
        projectsBySlug.set(slug, row);
        rows.push(row);
      }
      return { rows };
    }
    if (/^select\b.*"workspaces"/i.test(sqlStr)) {
      return {
        rows: params
          .map((p) => workspacesBySlug.get(String(p)))
          .filter((r): r is unknown[] => r !== undefined),
      };
    }
    if (/^select\b.*"projects"/i.test(sqlStr)) {
      return {
        rows: params
          .map((p) => projectsBySlug.get(String(p)))
          .filter((r): r is unknown[] => r !== undefined),
      };
    }
    return { rows: [] };
  };

  return { query: queryFn };
}

describe('examples/cloudflare-postgres-neon', () => {
  it('seeds via real drizzle-orm/neon-http NeonHttpSession without triggering unsupported transactions', async () => {
    const client = createInMemoryNeonHttpClient();
    const db = drizzleNeonHttp(client as unknown as NeonQueryFunction<false, false>, { schema });

    const report = inspect();
    expect(report.lowConfidenceCount).toBe(0);

    const first = await runScenario(db, localDevScenario, { mode: 'reset', target: 'local' });
    expect(first.summary.totalRows).toBe(12); // 3 workspaces + 9 projects

    const second = await runScenario(db, localDevScenario, { mode: 'skipExisting' });
    expect(second.summary.tables.find((t) => t.tableName === 'workspaces')).toMatchObject({
      inserted: 0,
      skipped: 3,
    });
  });

  it.skipIf(!liveNeonUrl)(
    'runs live Neon serverless seeding, skipExisting hydration, and withTestPlan rollback against Docker Postgres + wsproxy',
    async () => {
      if (!useLocalProxy) {
        // Real cloud Neon supports both HTTP (/sql) and WebSocket Pool
        const httpDb = createNeonHttpDb(liveNeonUrl as string, false);
        const httpSeeded = await runScenario(httpDb, localDevScenario, {
          mode: 'reset',
          target: 'thulir-neon-test',
        });
        expect(httpSeeded.summary.totalRows).toBe(12);
      }

      const { db: poolDb, close } = createNeonPoolDb(liveNeonUrl as string, useLocalProxy);
      try {
        // THULIR_NEON_URL exists only for this suite, so whatever it points at may be cleared
        const target = describeTarget(poolDb).address;
        const seeded = await runScenario(poolDb, localDevScenario, { mode: 'reset', target });
        expect(seeded.summary.totalRows).toBe(12);

        const skipped = await runScenario(poolDb, localDevScenario, { mode: 'skipExisting' });
        expect(skipped.summary.tables.find((t) => t.tableName === 'workspaces')).toMatchObject({
          inserted: 0,
          skipped: 3,
        });

        const before = (await poolDb.select().from(schema.projects)).length;
        await withTestPlan(poolDb, { seed: 'neon-pool-tx' }, async (tx, plan) => {
          const ws = plan.add(schema.workspaces, { slug: 'ephemeral-ws' });
          plan.add(projectFactory.traits.archived, { workspaceId: ws, slug: 'ephemeral-proj' });
          await plan.push();
          expect((await tx.select().from(schema.projects)).length).toBe(before + 1);
        });
        expect((await poolDb.select().from(schema.projects)).length).toBe(before);
      } finally {
        await close();
      }
    },
  );
});
