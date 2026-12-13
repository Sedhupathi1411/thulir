import { describe, expect, it } from 'vitest';
import { createFactoryRegistry } from '../factory/types.ts';
import type { ColumnMeta, SchemaMeta, TableMeta } from '../schema/types.ts';
import { expandPlan, type PlanGraph, synthesizeAutoParents, validatePlan } from './plan.ts';
import {
  PICK_FROM_SYMBOL,
  ROW_REF_SYMBOL,
  ROWS_REF_SYMBOL,
  type RowRef,
  type RowsRef,
} from './types.ts';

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
    compositeUniqueKeys: [],
    compositeForeignKeys: [],
  };
}

function makeTestSchema(): SchemaMeta {
  const plans = makeTable('plans', [
    col({ name: 'id', primaryKey: true }),
    col({ name: 'slug', unique: true }),
  ]);
  const organizations = makeTable('organizations', [
    col({ name: 'id', primaryKey: true }),
    col({ name: 'slug', unique: true }),
    col({
      name: 'plan_id',
      propertyName: 'planId',
      foreignKey: { targetTable: 'plans', targetColumn: 'id' },
    }),
  ]);
  const users = makeTable('users', [
    col({ name: 'id', primaryKey: true }),
    col({ name: 'email', unique: true }),
    col({
      name: 'org_id',
      propertyName: 'orgId',
      foreignKey: { targetTable: 'organizations', targetColumn: 'id' },
    }),
  ]);
  const tasks = makeTable('tasks', [
    col({ name: 'id', primaryKey: true }),
    col({
      name: 'created_by_id',
      propertyName: 'createdById',
      foreignKey: { targetTable: 'users', targetColumn: 'id' },
    }),
    col({
      name: 'assignee_id',
      propertyName: 'assigneeId',
      nullable: true,
      foreignKey: { targetTable: 'users', targetColumn: 'id' },
    }),
  ]);
  const userFollows = makeTable('user_follows', [
    col({
      name: 'follower_id',
      propertyName: 'followerId',
      primaryKey: true,
      foreignKey: { targetTable: 'users', targetColumn: 'id' },
    }),
    col({
      name: 'followee_id',
      propertyName: 'followeeId',
      primaryKey: true,
      foreignKey: { targetTable: 'users', targetColumn: 'id' },
    }),
  ]);

  return {
    dialect: 'sqlite',
    tables: new Map([
      ['plans', plans],
      ['organizations', organizations],
      ['users', users],
      ['tasks', tasks],
      ['user_follows', userFollows],
    ]),
  };
}

describe('validatePlan', () => {
  const schema = makeTestSchema();

  it('enforces UNGROUPED_SIBLING_COHORTS for scenarios while allowing anchored records and tests', () => {
    const ungroupedScenario: PlanGraph = {
      rootSeed: 'v1',
      isScenario: true,
      nodes: [
        { id: 'r1', kind: 'addMany', tableName: 'plans', count: 2, groupPath: [] },
        { id: 'r2', kind: 'addMany', tableName: 'plans', count: 3, groupPath: [] },
      ],
    };
    const scenarioIssues = validatePlan(ungroupedScenario, schema);
    expect(scenarioIssues.some((i) => i.code === 'UNGROUPED_SIBLING_COHORTS')).toBe(true);

    // Same graph in a test (isScenario: false) is allowed
    const testIssues = validatePlan({ ...ungroupedScenario, isScenario: false }, schema);
    expect(testIssues.some((i) => i.code === 'UNGROUPED_SIBLING_COHORTS')).toBe(false);

    // Auto-anchored single adds (unique literal slug) do NOT trigger UNGROUPED_SIBLING_COHORTS
    const anchoredScenario: PlanGraph = {
      rootSeed: 'v1',
      isScenario: true,
      nodes: [
        {
          id: 'p1',
          kind: 'add',
          tableName: 'plans',
          count: 1,
          groupPath: [],
          overrides: { slug: 'free' },
        },
        {
          id: 'p2',
          kind: 'add',
          tableName: 'plans',
          count: 1,
          groupPath: [],
          overrides: { slug: 'pro' },
        },
      ],
    };
    expect(validatePlan(anchoredScenario, schema)).toEqual([]);
  });

  it('catches DUPLICATE_GROUP, UNKNOWN_TABLE, INVALID_FK_REF, AMBIGUOUS_SCOPED_FK, and INVALID_CONNECT', () => {
    const usersRef: RowsRef = { [ROWS_REF_SYMBOL]: true, id: 'u_rows', tableName: 'users' };
    const planRef: RowRef = { [ROW_REF_SYMBOL]: true, id: 'p1', tableName: 'plans' };
    const missingRef: RowRef = { [ROW_REF_SYMBOL]: true, id: 'missing', tableName: 'plans' };
    const itemRef: RowRef = { [ROW_REF_SYMBOL]: true, id: 'item_u', tableName: 'users' };

    const badGraph: PlanGraph = {
      rootSeed: 'v1',
      isScenario: true,
      duplicateGroups: ['dup-group'],
      nodes: [
        { id: 'bad_tbl', kind: 'add', tableName: 'nonexistent', count: 1, groupPath: [] },
        { id: 'p1', kind: 'add', tableName: 'plans', count: 1, groupPath: [] },
        {
          id: 'u_rows',
          kind: 'addMany',
          tableName: 'users',
          count: 2,
          groupPath: [],
          // Wrong FK target table: users.orgId expects organizations, got plans
          overrides: { orgId: planRef },
        },
        {
          id: 'o_bad',
          kind: 'add',
          tableName: 'organizations',
          count: 1,
          groupPath: [],
          overrides: { planId: missingRef },
        },
        {
          id: 'fe_users',
          kind: 'forEach',
          source: usersRef,
          itemRef,
          groupPath: [],
          children: [
            // tasks has BOTH createdById and assigneeId -> users; neither bound => AMBIGUOUS_SCOPED_FK
            { id: 't1', kind: 'add', tableName: 'tasks', count: 1, groupPath: [] },
          ],
        },
        // Self-M:N connect without explicit leftFkColumn/rightFkColumn => INVALID_CONNECT
        {
          id: 'c1',
          kind: 'connect',
          joinTableName: 'user_follows',
          left: usersRef,
          right: usersRef,
          perLeft: 1,
          groupPath: [],
        },
      ],
    };

    const issues = validatePlan(badGraph, schema);
    const codes = new Set(issues.map((i) => i.code));
    expect(codes.has('DUPLICATE_GROUP')).toBe(true);
    expect(codes.has('UNKNOWN_TABLE')).toBe(true);
    expect(codes.has('INVALID_FK_REF')).toBe(true);
    expect(codes.has('AMBIGUOUS_SCOPED_FK')).toBe(true);
    expect(codes.has('INVALID_CONNECT')).toBe(true);
  });

  it('emits a SCHEMA_CYCLE warning (not error) for non-nullable cycles', () => {
    const cyclicSchema: SchemaMeta = {
      dialect: 'postgresql',
      tables: new Map([
        [
          'a',
          makeTable('a', [
            col({ name: 'id', primaryKey: true }),
            col({
              name: 'b_id',
              propertyName: 'bId',
              foreignKey: { targetTable: 'b', targetColumn: 'id' },
            }),
          ]),
        ],
        [
          'b',
          makeTable('b', [
            col({ name: 'id', primaryKey: true }),
            col({
              name: 'a_id',
              propertyName: 'aId',
              foreignKey: { targetTable: 'a', targetColumn: 'id' },
            }),
          ]),
        ],
      ]),
    };

    const issues = validatePlan(
      {
        rootSeed: 'v1',
        isScenario: false,
        nodes: [
          { id: 'a1', kind: 'add', tableName: 'a', count: 1, groupPath: [] },
          { id: 'b1', kind: 'add', tableName: 'b', count: 1, groupPath: [] },
        ],
      },
      cyclicSchema,
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'warning', code: 'SCHEMA_CYCLE' });
  });
});

describe('synthesizeAutoParents & expandPlan', () => {
  const schema = makeTestSchema();

  it('synthesizes deduplicated parent chains using registered factories and supports fillRemaining', () => {
    const planFactory = {
      tableName: 'plans',
      columns: { slug: 'auto-plan' },
      traits: {},
      activeTraits: [],
    };
    const factories = createFactoryRegistry([planFactory]);

    const graph: PlanGraph = {
      rootSeed: 'auto-v1',
      isScenario: false,
      nodes: [{ id: 'u1', kind: 'add', tableName: 'users', count: 1, groupPath: [] }],
    };

    const normalized = synthesizeAutoParents(graph, schema, factories);
    const expanded = expandPlan(normalized, schema, factories);

    const tables = expanded.batches.map((b) => b.tableName);
    expect(tables).toEqual(['plans', 'organizations', 'users']);

    const planSpec = expanded.batches[0]?.rows[0];
    expect(planSpec?.factory).toBe(planFactory);

    const userSpec = expanded.batches[2]?.rows[0];
    const orgSpec = expanded.batches[1]?.rows[0];
    expect(userSpec?.edges[0]?.targetRowId).toBe(orgSpec?.rowId);
    expect(orgSpec?.edges[0]?.targetRowId).toBe(planSpec?.rowId);

    // Also test fillRemaining
    const filled = synthesizeAutoParents(
      { ...graph, fillRemaining: { count: 2 } },
      schema,
      factories,
    );
    const filledExpanded = expandPlan(filled, schema, factories);
    expect(filledExpanded.batches.map((b) => b.tableName).sort()).toEqual([
      'organizations',
      'plans',
      'tasks',
      'user_follows',
      'users',
    ]);
  });

  it('expands nested forEach with lexical pickFrom scoping, addMany({ forEach }), and self-M:N connect', () => {
    const orgsRef: RowsRef = { [ROWS_REF_SYMBOL]: true, id: 'orgs', tableName: 'organizations' };
    const orgItemRef: RowRef = {
      [ROW_REF_SYMBOL]: true,
      id: 'org_item',
      tableName: 'organizations',
    };
    const orgUsersRef: RowsRef = { [ROWS_REF_SYMBOL]: true, id: 'org_users', tableName: 'users' };
    const planRef: RowRef = { [ROW_REF_SYMBOL]: true, id: 'p0', tableName: 'plans' };

    const graph: PlanGraph = {
      rootSeed: 'nested-v1',
      isScenario: false,
      nodes: [
        { id: 'p0', kind: 'add', tableName: 'plans', count: 1, groupPath: [] },
        {
          id: 'orgs',
          kind: 'addMany',
          tableName: 'organizations',
          count: 2,
          groupPath: [],
          overrides: { planId: planRef },
        },
        {
          id: 'fe_orgs',
          kind: 'forEach',
          source: orgsRef,
          itemRef: orgItemRef,
          groupPath: [],
          children: [
            // Inherits orgId from orgItemRef
            { id: 'org_users', kind: 'addMany', tableName: 'users', count: 3, groupPath: [] },
            // pickFrom(org_users) must only pick users belonging to THIS org!
            {
              id: 'org_tasks',
              kind: 'addMany',
              tableName: 'tasks',
              count: 4,
              groupPath: [],
              overrides: {
                createdById: { [PICK_FROM_SYMBOL]: true, source: orgUsersRef },
              },
            },
            // Self-M:N connect within this org's users (no self-follows, no duplicate pairs)
            {
              id: 'org_follows',
              kind: 'connect',
              joinTableName: 'user_follows',
              left: orgUsersRef,
              right: orgUsersRef,
              perLeft: 2,
              leftFkColumn: 'follower_id',
              rightFkColumn: 'followee_id',
              groupPath: [],
            },
          ],
        },
      ],
    };

    const expanded = expandPlan(graph, schema, createFactoryRegistry());
    const userBatch = expanded.batches.find((b) => b.tableName === 'users');
    const taskBatch = expanded.batches.find((b) => b.tableName === 'tasks');
    const followBatch = expanded.batches.find((b) => b.tableName === 'user_follows');

    expect(userBatch?.rows).toHaveLength(6);
    expect(taskBatch?.rows).toHaveLength(8);
    expect(followBatch?.rows).toHaveLength(12);

    // Map each user to its org
    const userOrg = new Map<string, string>();
    for (const u of userBatch?.rows ?? []) {
      const orgEdge = u.edges.find((e) => e.fkColumn === 'orgId');
      expect(orgEdge).toBeDefined();
      if (orgEdge) userOrg.set(u.rowId, orgEdge.targetRowId);
    }

    // Verify lexical scoping: first 4 tasks belong to org#0's users, next 4 to org#1's users
    const org0Id = expanded.rowIdsByRefId.get('orgs')?.[0];
    const org1Id = expanded.rowIdsByRefId.get('orgs')?.[1];
    for (const t of (taskBatch?.rows ?? []).slice(0, 4)) {
      const creatorId = t.edges.find((e) => e.fkColumn === 'createdById')?.targetRowId ?? '';
      expect(userOrg.get(creatorId)).toBe(org0Id);
    }
    for (const t of (taskBatch?.rows ?? []).slice(4, 8)) {
      const creatorId = t.edges.find((e) => e.fkColumn === 'createdById')?.targetRowId ?? '';
      expect(userOrg.get(creatorId)).toBe(org1Id);
    }

    // Verify self-M:N follows have zero self-edges and zero duplicate pairs
    const seenPairs = new Set<string>();
    for (const f of followBatch?.rows ?? []) {
      const follower = f.edges.find((e) => e.fkColumn === 'followerId')?.targetRowId;
      const followee = f.edges.find((e) => e.fkColumn === 'followeeId')?.targetRowId;
      expect(follower).not.toBe(followee);
      expect(userOrg.get(follower ?? '')).toBe(userOrg.get(followee ?? ''));
      const key = `${follower}->${followee}`;
      expect(seenPairs.has(key)).toBe(false);
      seenPairs.add(key);
    }
  });
});
