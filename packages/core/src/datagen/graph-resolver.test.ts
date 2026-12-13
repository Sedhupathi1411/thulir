import { describe, expect, it } from 'vitest';
import { defineDataset } from '../factory/dataset.ts';
import { createFactoryRegistry, type FactoryDefinition } from '../factory/types.ts';
import type { ExpandedPlan, ExpandedRowSpec } from '../graph/types.ts';
import type { ColumnMeta, SchemaMeta, TableMeta } from '../schema/types.ts';
import { CellCycleError, resolveGraphValues } from './graph-resolver.ts';
import { createUniqueTracker } from './unique.ts';

function col(overrides: Partial<ColumnMeta> & { name: string }): ColumnMeta {
  return {
    propertyName: overrides.propertyName ?? overrides.name,
    dataType: { kind: 'string' },
    nullable: false,
    primaryKey: false,
    unique: false,
    hasDefault: false,
    autoIncrement: false,
    ...overrides,
  };
}

function makeTable(name: string, columns: readonly ColumnMeta[]): TableMeta {
  return {
    name,
    columns,
    primaryKey: columns.filter((c) => c.primaryKey).map((c) => c.name),
    uniqueConstraints: [],
    compositeForeignKeys: [],
  };
}

function buildPlan(
  rowsByTable: readonly { tableName: string; rows: readonly ExpandedRowSpec[] }[],
): ExpandedPlan {
  const rowsById = new Map<string, ExpandedRowSpec>();
  const rowIdsByRefId = new Map<string, string[]>();
  for (const batch of rowsByTable) {
    for (const row of batch.rows) {
      rowsById.set(row.rowId, row);
      const list = rowIdsByRefId.get(row.refId) ?? [];
      list.push(row.rowId);
      rowIdsByRefId.set(row.refId, list);
    }
  }
  return { batches: rowsByTable, rowsById, rowIdsByRefId };
}

describe('resolveGraphValues — 3-state Cell DAG, cycles & Suspense replay', () => {
  it('resolves sibling row properties lazily regardless of column declaration order', async () => {
    const users = makeTable('users', [
      col({ name: 'email' }), // declared BEFORE firstName & lastName!
      col({ name: 'slug' }),
      col({ name: 'full_name', propertyName: 'fullName' }),
      col({ name: 'first_name', propertyName: 'firstName' }),
      col({ name: 'last_name', propertyName: 'lastName' }),
    ]);
    const schema: SchemaMeta = { dialect: 'sqlite', tables: new Map([['users', users]]) };
    const plan = buildPlan([
      {
        tableName: 'users',
        rows: [
          {
            rowId: 'users:0',
            refId: 'r0',
            tableName: 'users',
            rowPath: 'users/#0',
            index: 0,
            kind: 'add',
            overrides: { firstName: 'Grace', lastName: 'Hopper' },
            edges: [],
          },
        ],
      },
    ]);

    const res = await resolveGraphValues({
      schema,
      plan,
      rootSeed: 'lazy-order',
      factories: createFactoryRegistry(),
      uniqueTracker: createUniqueTracker(),
    });

    const row = res.valuesByRowId.get('users:0');
    expect(row?.fullName).toBe('Grace Hopper');
    expect(row?.email).toMatch(/^grace\.hopper@/);
  });

  it('throws CellCycleError with exact source annotations across factory + built-in heuristic cycles', async () => {
    const users = makeTable('users', [
      col({ name: 'first_name', propertyName: 'firstName' }),
      col({ name: 'last_name', propertyName: 'lastName' }),
      col({ name: 'email' }),
    ]);
    const schema: SchemaMeta = { dialect: 'sqlite', tables: new Map([['users', users]]) };

    const userFactory: FactoryDefinition = {
      tableName: 'users',
      columns: {
        firstName: ({ row }) => String(row.email).split('@')[0] ?? 'x',
      },
      traits: {},
      activeTraits: [],
    };

    const plan = buildPlan([
      {
        tableName: 'users',
        rows: [
          {
            rowId: 'users:0',
            refId: 'r0',
            tableName: 'users',
            rowPath: 'users/#0',
            index: 0,
            kind: 'add',
            factory: userFactory,
            overrides: {},
            edges: [],
          },
        ],
      },
    ]);

    await expect(
      resolveGraphValues({
        schema,
        plan,
        rootSeed: 'cycle-test',
        factories: createFactoryRegistry([userFactory]),
        uniqueTracker: createUniqueTracker(),
      }),
    ).rejects.toThrowError(CellCycleError);

    try {
      await resolveGraphValues({
        schema,
        plan,
        rootSeed: 'cycle-test',
        factories: createFactoryRegistry([userFactory]),
        uniqueTracker: createUniqueTracker(),
      });
    } catch (err) {
      expect(err).toBeInstanceOf(CellCycleError);
      const cycleErr = err as CellCycleError;
      expect(cycleErr.cycle).toEqual([
        'users#0.firstName (factory)',
        'users#0.email (built-in heuristic)',
        'users#0.firstName (factory)',
      ]);
    }
  });

  it('detects async cycles after await while allowing valid bidirectional 1:1 table links', async () => {
    const users = makeTable('users', [
      col({ name: 'id', primaryKey: true }),
      col({ name: 'username' }),
      col({ name: 'full_name', propertyName: 'fullName' }),
    ]);
    const userProfiles = makeTable('user_profiles', [
      col({ name: 'id', primaryKey: true }),
      col({
        name: 'user_id',
        propertyName: 'userId',
        foreignKey: { targetTable: 'users', targetColumn: 'id' },
      }),
      col({ name: 'handle' }),
      col({ name: 'badge' }),
    ]);
    const schema: SchemaMeta = {
      dialect: 'sqlite',
      tables: new Map([
        ['users', users],
        ['user_profiles', userProfiles],
      ]),
    };

    // Valid bidirectional link: users.username -> userProfiles.handle AND userProfiles.badge -> users.fullName
    const userFactory: FactoryDefinition = {
      tableName: 'users',
      columns: {
        fullName: 'Linus Torvalds',
        username: ({ related }) => String(related('user_profiles').handle),
      },
      traits: {},
      activeTraits: [],
    };
    const profileFactory: FactoryDefinition = {
      tableName: 'user_profiles',
      columns: {
        handle: 'torvalds',
        badge: ({ related }) => `verified:${String(related('users').fullName)}`,
      },
      traits: {},
      activeTraits: [],
    };

    const plan = buildPlan([
      {
        tableName: 'users',
        rows: [
          {
            rowId: 'users:0',
            refId: 'u0',
            tableName: 'users',
            rowPath: 'users/#0',
            index: 0,
            kind: 'add',
            factory: userFactory,
            overrides: {},
            edges: [],
          },
        ],
      },
      {
        tableName: 'user_profiles',
        rows: [
          {
            rowId: 'user_profiles:0',
            refId: 'p0',
            tableName: 'user_profiles',
            rowPath: 'user_profiles/#0',
            index: 0,
            kind: 'add',
            factory: profileFactory,
            overrides: {},
            edges: [{ fkColumn: 'userId', targetTable: 'users', targetRowId: 'users:0' }],
          },
        ],
      },
    ]);

    const res = await resolveGraphValues({
      schema,
      plan,
      rootSeed: 'bidir-ok',
      factories: createFactoryRegistry([userFactory, profileFactory]),
      uniqueTracker: createUniqueTracker(),
    });

    expect(res.valuesByRowId.get('users:0')?.username).toBe('torvalds');
    expect(res.valuesByRowId.get('user_profiles:0')?.badge).toBe('verified:Linus Torvalds');

    // Now test an async cycle after await: a (sync) -> b (async after await) -> a
    const cyclicFactory: FactoryDefinition = {
      tableName: 'users',
      columns: {
        username: ({ row }) => String(row.fullName),
        fullName: async ({ row }) => {
          await Promise.resolve();
          return String(row.username);
        },
      },
      traits: {},
      activeTraits: [],
    };

    const cyclicPlan = buildPlan([
      {
        tableName: 'users',
        rows: [
          {
            rowId: 'users:0',
            refId: 'u0',
            tableName: 'users',
            rowPath: 'users/#0',
            index: 0,
            kind: 'add',
            factory: cyclicFactory,
            overrides: {},
            edges: [],
          },
        ],
      },
    ]);

    await expect(
      resolveGraphValues({
        schema,
        plan: cyclicPlan,
        rootSeed: 'async-cycle',
        factories: createFactoryRegistry([cyclicFactory]),
        uniqueTracker: createUniqueTracker(),
      }),
    ).rejects.toThrowError(CellCycleError);
  });

  it('supports Suspense-style async replay with deterministic cellSeed across sync -> sync -> async chains', async () => {
    const users = makeTable('users', [
      col({ name: 'token' }),
      col({ name: 'middle' }),
      col({ name: 'password_hash', propertyName: 'passwordHash' }),
      col({ name: 'city' }),
    ]);
    const schema: SchemaMeta = { dialect: 'sqlite', tables: new Map([['users', users]]) };

    let hashCalls = 0;
    const factory: FactoryDefinition = {
      tableName: 'users',
      columns: {
        // Sync consumer reads sync middle -> reads async passwordHash + async dataset city
        token: ({ row, faker }) =>
          `${String(row.middle)}:${String(row.city)}:${faker.string.alphanumeric(6)}`,
        middle: ({ row }) => `mid(${String(row.passwordHash)})`,
        passwordHash: async () => {
          hashCalls++;
          await new Promise((r) => setTimeout(r, 5));
          return 'scrypt$demo123';
        },
      },
      traits: {},
      activeTraits: [],
    };

    const asyncDataset = defineDataset({
      name: 'async-cities',
      fields: { city: 'city' },
      records: async () => {
        await Promise.resolve();
        return [{ city: 'Kochi' }];
      },
    });

    const makeRun = async () =>
      resolveGraphValues({
        schema,
        plan: buildPlan([
          {
            tableName: 'users',
            rows: [
              {
                rowId: 'users:0',
                refId: 'u0',
                tableName: 'users',
                rowPath: 'users/#0',
                index: 0,
                kind: 'add',
                factory,
                overrides: {},
                edges: [],
              },
            ],
          },
        ]),
        rootSeed: 'suspense-v1',
        factories: createFactoryRegistry([factory]),
        datasets: [asyncDataset],
        uniqueTracker: createUniqueTracker(),
      });

    const run1 = await makeRun();
    expect(hashCalls).toBe(1);
    const run2 = await makeRun();
    expect(hashCalls).toBe(2);

    const row1 = run1.valuesByRowId.get('users:0');
    const row2 = run2.valuesByRowId.get('users:0');
    expect(row1?.token).toMatch(/^mid\(scrypt\$demo123\):Kochi:[A-Za-z0-9]{6}$/);
    expect(row1?.token).toBe(row2?.token);
  });

  it('disambiguates multiple FKs with viaColumn and errors cleanly when ambiguous', async () => {
    const users = makeTable('users', [
      col({ name: 'id', primaryKey: true }),
      col({ name: 'name' }),
    ]);
    const deals = makeTable('deals', [
      col({ name: 'id', primaryKey: true }),
      col({
        name: 'buyer_id',
        propertyName: 'buyerId',
        foreignKey: { targetTable: 'users', targetColumn: 'id' },
      }),
      col({
        name: 'seller_id',
        propertyName: 'sellerId',
        foreignKey: { targetTable: 'users', targetColumn: 'id' },
      }),
      col({ name: 'summary' }),
    ]);
    const schema: SchemaMeta = {
      dialect: 'sqlite',
      tables: new Map([
        ['users', users],
        ['deals', deals],
      ]),
    };

    const ambiguousFactory: FactoryDefinition = {
      tableName: 'deals',
      columns: {
        summary: ({ related }) => String(related('users').name),
      },
      traits: {},
      activeTraits: [],
    };

    const explicitFactory: FactoryDefinition = {
      tableName: 'deals',
      columns: {
        summary: ({ related }) =>
          `${String(related('users', 'buyerId').name)}<-${String(related('users', 'seller_id').name)}`,
      },
      traits: {},
      activeTraits: [],
    };

    const makeDealsPlan = (factory: FactoryDefinition) =>
      buildPlan([
        {
          tableName: 'users',
          rows: [
            {
              rowId: 'users:0',
              refId: 'u0',
              tableName: 'users',
              rowPath: 'users/#0',
              index: 0,
              kind: 'add',
              overrides: { name: 'BuyerCo' },
              edges: [],
            },
            {
              rowId: 'users:1',
              refId: 'u1',
              tableName: 'users',
              rowPath: 'users/#1',
              index: 1,
              kind: 'add',
              overrides: { name: 'SellerCo' },
              edges: [],
            },
          ],
        },
        {
          tableName: 'deals',
          rows: [
            {
              rowId: 'deals:0',
              refId: 'd0',
              tableName: 'deals',
              rowPath: 'deals/#0',
              index: 0,
              kind: 'add',
              factory,
              overrides: {},
              edges: [
                { fkColumn: 'buyerId', targetTable: 'users', targetRowId: 'users:0' },
                { fkColumn: 'sellerId', targetTable: 'users', targetRowId: 'users:1' },
              ],
            },
          ],
        },
      ]);

    await expect(
      resolveGraphValues({
        schema,
        plan: makeDealsPlan(ambiguousFactory),
        rootSeed: 'ambig',
        factories: createFactoryRegistry([ambiguousFactory]),
        uniqueTracker: createUniqueTracker(),
      }),
    ).rejects.toThrow(/Ambiguous related\("users"\)/);

    const ok = await resolveGraphValues({
      schema,
      plan: makeDealsPlan(explicitFactory),
      rootSeed: 'ambig',
      factories: createFactoryRegistry([explicitFactory]),
      uniqueTracker: createUniqueTracker(),
    });
    expect(ok.valuesByRowId.get('deals:0')?.summary).toBe('BuyerCo<-SellerCo');
  });
});
