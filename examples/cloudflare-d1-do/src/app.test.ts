import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle as drizzleD1 } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vitest';
import * as d1Schema from './db/d1-schema.ts';
import { d1Scenario, d1Thulir } from './seed/d1.ts';
import { createWorkspaceService } from './workspace-service.ts';

const D1_INIT_SQL = readFileSync(
  path.resolve(import.meta.dirname, '../drizzle/0000_d1_init.sql'),
  'utf8',
);

function createLocalD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys = ON;\n${D1_INIT_SQL}`);

  const makeStmt = (sqlStr: string, params: unknown[] = []) => {
    const bound = () => params as (string | number | Uint8Array | null)[];
    return {
      bind(...values: unknown[]) {
        return makeStmt(sqlStr, values);
      },
      async run() {
        const res = sqlite.prepare(sqlStr).run(...bound());
        return { success: true, results: [], meta: { changes: res.changes } };
      },
      async all() {
        return { success: true, results: sqlite.prepare(sqlStr).all(...bound()), meta: {} };
      },
      async raw() {
        const stmt = sqlite.prepare(sqlStr);
        stmt.setReturnArrays(true);
        return stmt.all(...bound());
      },
      async first() {
        return sqlite.prepare(sqlStr).get(...bound()) ?? null;
      },
    };
  };

  return {
    prepare: (sqlStr: string) => makeStmt(sqlStr),
    batch: async (stmts: { all(): Promise<unknown> }[]) => Promise.all(stmts.map((s) => s.all())),
  } as unknown as D1Database;
}

/**
 * Local DurableObjectStorage harness backed by real `node:sqlite` implementing
 * Cloudflare DO's synchronous `storage.sql.exec(...)` cursor and `transactionSync()`.
 */
function createLocalDoStorage(): DurableObjectStorage {
  const sqlite = new DatabaseSync(':memory:');

  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      const trimmed = query.trim();
      if (bindings.length === 0 && trimmed.includes(';')) {
        sqlite.exec(trimmed);
        return {
          toArray: () => [],
          raw: () => ({ toArray: () => [] }),
          next: () => ({ value: undefined, done: true }),
        };
      }

      const stmt = sqlite.prepare(query);
      const cast = bindings as (string | number | Uint8Array | null)[];
      const hasRows = /\b(select|returning)\b/i.test(query);

      if (!hasRows) {
        stmt.run(...cast);
        return {
          toArray: () => [],
          raw: () => ({ toArray: () => [] }),
          next: () => ({ value: undefined, done: true }),
        };
      }

      const objRows = stmt.all(...cast);
      const rawStmt = sqlite.prepare(query);
      rawStmt.setReturnArrays(true);
      const rawRows =
        hasRows && /\bselect\b/i.test(query)
          ? rawStmt.all(...cast)
          : objRows.map((r) => Object.values(r as Record<string, unknown>));

      return {
        toArray: () => objRows,
        raw: () => ({ toArray: () => rawRows }),
        next: () => ({ value: objRows[0], done: objRows.length === 0 }),
      };
    },
  };

  return {
    sql,
    transactionSync<T>(closure: () => T): T {
      const res = closure();
      if (res && typeof (res as { then?: unknown }).then === 'function') {
        throw new Error('transactionSync does not accept async callbacks');
      }
      return res;
    },
  } as unknown as DurableObjectStorage;
}

describe('examples/cloudflare-d1-do (real drizzle-orm/d1 + real drizzle-orm/durable-sqlite)', () => {
  it('seeds global D1 orgs/users and isolated per-org Durable Object SQLite workspaces', async () => {
    const d1 = createLocalD1();
    const d1Db = drizzleD1(d1, { schema: d1Schema });

    const d1Seeded = await d1Thulir.runScenario(d1Db, d1Scenario, {
      mode: 'reset',
      target: 'local',
    });
    expect(d1Seeded.summary.totalRows).toBe(6);

    const orgs = await d1Db.select().from(d1Schema.organizations);
    expect(orgs.map((o) => o.slug).sort()).toEqual(['acme', 'beta']);

    // Create two separate tenant Durable Object SQLite instances
    const acmeDo = createWorkspaceService(createLocalDoStorage());
    acmeDo.initSchema();
    const betaDo = createWorkspaceService(createLocalDoStorage());
    betaDo.initSchema();

    const acmeSummary = await acmeDo.seedWorkspace('acme', 'reset');
    const betaSummary = await betaDo.seedWorkspace('beta', 'reset');

    expect(acmeSummary.totalRows).toBe(15); // 3 boards + 12 cards
    expect(betaSummary.totalRows).toBe(15);

    const acmeBoards = acmeDo.listBoards();
    const betaBoards = betaDo.listBoards();
    expect(acmeBoards).toHaveLength(3);
    expect(betaBoards).toHaveLength(3);

    // Different orgSlugs produce distinct deterministic board IDs
    expect(acmeBoards[0]?.id).not.toBe(betaBoards[0]?.id);

    // Cards are linked to each board via FK inside DO SQLite
    const roadmap = acmeBoards.find((b) => b.slug === 'roadmap');
    expect(roadmap).toBeDefined();
    expect(acmeDo.listCards(roadmap?.id ?? '')).toHaveLength(4);

    // Re-seeding with skipExisting inside DO SQLite preserves rows idempotently
    const skipSummary = await acmeDo.seedWorkspace('acme', 'skipExisting');
    expect(skipSummary.tables.find((t) => t.tableName === 'boards')).toMatchObject({
      inserted: 0,
      skipped: 3,
    });
  });
});
