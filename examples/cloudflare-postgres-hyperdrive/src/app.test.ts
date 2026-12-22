import { describe, expect, it } from 'vitest';
import { createPgDb } from './db/index.ts';
import { organizations, users } from './db/schema.ts';
import { inspect, runScenario, userFactory, withTestPlan } from './seed/index.ts';
import { localDevScenario } from './seed/scenario.ts';

// Deliberately ignores DATABASE_URL: this suite resets the database it connects to
const livePgUrl = process.env.THULIR_PG_HYPERDRIVE_URL;
if (process.env.THULIR_REQUIRE_LIVE_DB && !livePgUrl) {
  throw new Error('THULIR_PG_HYPERDRIVE_URL is required when THULIR_REQUIRE_LIVE_DB is set');
}

describe('examples/cloudflare-postgres-hyperdrive', () => {
  it('audits Postgres schema confidence and runs deterministic dry-run without DB', async () => {
    const report = inspect();
    expect(report.totalColumns).toBeGreaterThan(15);

    const run1 = await runScenario(undefined, localDevScenario, {
      dryRun: true,
      showSamples: true,
    });
    const run2 = await runScenario(undefined, localDevScenario, {
      dryRun: true,
      showSamples: true,
    });
    expect(run1.summary).toEqual(run2.summary);
    expect(run1.summary.totalRows).toBeGreaterThan(25);
  });

  it.skipIf(!livePgUrl)(
    'runs live Postgres seed, skipExisting hydration, and withTestPlan transaction rollback against Docker Postgres',
    async () => {
      const { db, close } = createPgDb(livePgUrl as string);
      try {
        const first = await runScenario(db, localDevScenario, { mode: 'reset' });
        expect(first.summary.totalRows).toBeGreaterThan(25);

        const second = await runScenario(db, localDevScenario, { mode: 'skipExisting' });
        expect(second.summary.tables.find((t) => t.tableName === 'users')?.inserted).toBe(0);

        const beforeCount = (await db.select().from(users)).length;
        await withTestPlan(db, { seed: 'pg-tx-rollback' }, async (tx, plan) => {
          const org = plan.add(organizations, { slug: 'ephemeral-pg-org' });
          plan.add(userFactory.traits.suspended, { orgId: org });
          await plan.push();
          const insideTx = await tx.select().from(users);
          expect(insideTx.length).toBe(beforeCount + 1);
        });

        const afterCount = (await db.select().from(users)).length;
        expect(afterCount).toBe(beforeCount);
      } finally {
        await close();
      }
    },
  );
});
