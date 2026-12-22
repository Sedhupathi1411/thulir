import {
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createThulir, defineFactory } from '../src/index.ts';
import { DRIZZLE_MAJOR } from './drizzle-version.ts';

const accountStatusEnum = pgEnum('account_status', ['active', 'suspended']);

const pgPlans = pgTable('pg_plans', {
  id: serial('id').primaryKey(),
  slug: varchar('slug', { length: 40 }).notNull().unique(),
  name: text('name').notNull(),
  monthlyPrice: numeric('monthly_price', { precision: 10, scale: 2 }).notNull(),
  features: jsonb('features').$type<{ seats: number }>().notNull(),
});

const pgAccounts = pgTable('pg_accounts', {
  id: uuid('id').primaryKey(),
  planId: serial('plan_id')
    .notNull()
    .references(() => pgPlans.id),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: varchar('email', { length: 120 }).notNull().unique(),
  status: accountStatusEnum('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

const pgSchema = { pgPlans, pgAccounts };

function createMockPgProxyDb() {
  const executedSql: { sql: string; params: unknown[] }[] = [];
  let serialSeq = 1;
  const plansBySlug = new Map<string, unknown[]>();
  const accountsByEmail = new Map<string, unknown[]>();

  const db = drizzle(
    async (sqlStr, params) => {
      executedSql.push({ sql: sqlStr, params });

      if (/^delete\s+from\s+"pg_plans"/i.test(sqlStr)) {
        plansBySlug.clear();
        return { rows: [] };
      }
      if (/^delete\s+from\s+"pg_accounts"/i.test(sqlStr)) {
        accountsByEmail.clear();
        return { rows: [] };
      }

      if (/^insert\s+into\s+"pg_plans"/i.test(sqlStr)) {
        // Columns inserted: slug, name, monthly_price, features (4 params per row)
        const returned: unknown[][] = [];
        for (let i = 0; i < params.length; i += 4) {
          const slug = String(params[i]);
          const existing = plansBySlug.get(slug);
          const id = existing ? existing[0] : serialSeq++;
          const row = [id, params[i], params[i + 1], params[i + 2], params[i + 3]];
          plansBySlug.set(slug, row);
          returned.push(row);
        }
        return { rows: returned };
      }

      if (/^insert\s+into\s+"pg_accounts"/i.test(sqlStr)) {
        const isSkip = /on\s+conflict\s+do\s+nothing/i.test(sqlStr);
        const returned: unknown[][] = [];
        // Columns inserted: id, plan_id, first_name, last_name, email, status, created_at, updated_at (8 params per row)
        for (let i = 0; i < params.length; i += 8) {
          const email = String(params[i + 4]);
          if (isSkip && accountsByEmail.has(email)) {
            continue;
          }
          const row = [
            params[i],
            params[i + 1],
            params[i + 2],
            params[i + 3],
            params[i + 4],
            params[i + 5],
            params[i + 6],
            params[i + 7],
          ];
          accountsByEmail.set(email, row);
          returned.push(row);
        }
        return { rows: returned };
      }

      if (/^select\b.*"pg_accounts"/i.test(sqlStr)) {
        const matched: unknown[][] = [];
        for (const p of params) {
          const row = accountsByEmail.get(String(p));
          if (row) matched.push(row);
        }
        return { rows: matched };
      }

      return { rows: [] };
    },
    { schema: pgSchema },
  );

  return { db, executedSql };
}

// The mock answers in Drizzle 0.x's wire format; drivers.test.ts covers 1.x on a real engine
describe.skipIf(DRIZZLE_MAJOR >= 1)(
  'PostgreSQL dialect (pgTable: uuid, serial, pgEnum, jsonb, numeric, timestamp)',
  () => {
    it('generates deterministic PG values, compiles PG ON CONFLICT excluded syntax, and supports skipExisting hydration', async () => {
      const { db, executedSql } = createMockPgProxyDb();

      const accountFactory = defineFactory(pgAccounts, {
        matchBy: pgAccounts.email,
        columns: {
          status: 'active',
        },
      });

      const thulir = createThulir({
        schema: pgSchema,
        referenceDate: '2025-01-01T00:00:00.000Z',
        factories: [accountFactory],
      });

      const runSeed = async (mode: 'reset' | 'skipExisting') => {
        const plan = thulir.createPlan(db, { seed: 'pg-v1' });
        const pro = plan.upsert(
          pgPlans,
          {
            slug: 'pro',
            name: 'Pro',
            monthlyPrice: '29.00',
            features: { seats: 10 },
          },
          { on: pgPlans.slug },
        );
        const acct = plan.add(accountFactory, {
          planId: pro,
          firstName: 'Kavya',
          lastName: 'Menon',
        });
        const seeded = await plan.push({ mode, target: 'local' });
        return { seeded, pro, acct };
      };

      const first = await runSeed('reset');
      const proRow = first.seeded.get(first.pro);
      const acctRow = first.seeded.get(first.acct);

      expect(proRow.id).toBe(1);
      expect(proRow.features).toEqual({ seats: 10 });
      expect(acctRow.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(acctRow.planId).toBe(1);
      expect(acctRow.email).toMatch(/^kavya\.menon@/);
      expect(acctRow.updatedAt.getTime()).toBeGreaterThanOrEqual(acctRow.createdAt.getTime());

      // Confirm PostgreSQL `excluded."..."` upsert SQL was emitted
      const upsertSql = executedSql.find((q) => /on conflict.*do update set/i.test(q.sql));
      expect(upsertSql?.sql).toContain('"excluded"."name"');

      // Second run with skipExisting skips existing account and hydrates via findExisting
      const second = await runSeed('skipExisting');
      expect(second.seeded.get(second.acct).id).toBe(acctRow.id);
      expect(second.seeded.summary.tables.find((t) => t.tableName === 'pg_accounts')).toMatchObject(
        {
          inserted: 0,
          skipped: 1,
        },
      );
    });

    it('produces identical deterministic PG UUIDs, numeric, jsonb, enum, and timestamps across runs', async () => {
      const runDry = async () => {
        const thulir = createThulir({
          schema: pgSchema,
          referenceDate: '2025-01-01T00:00:00.000Z',
        });
        const plan = thulir.createPlan(undefined, { seed: 'pg-det' });
        const p = plan.add(pgPlans);
        const a = plan.add(pgAccounts, { planId: p });
        const res = await plan.push({ dryRun: true });
        return { planRow: res.get(p), acctRow: res.get(a) };
      };

      const a = await runDry();
      const b = await runDry();
      expect(a).toEqual(b);
    });
  },
);
