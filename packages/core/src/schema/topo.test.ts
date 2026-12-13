import { describe, expect, it } from 'vitest';
import { SchemaCycleError, topologicalSort } from './topo.ts';
import type { SchemaMeta, TableMeta } from './types.ts';

function makeTable(
  name: string,
  fks: readonly { col: string; target: string; nullable?: boolean }[] = [],
): TableMeta {
  return {
    name,
    columns: [
      {
        name: 'id',
        propertyName: 'id',
        dataType: { kind: 'uuid' },
        nullable: false,
        primaryKey: true,
        unique: true,
        autoIncrement: false,
        hasDefault: false,
      },
      ...fks.map((fk) => ({
        name: fk.col,
        propertyName: fk.col,
        dataType: { kind: 'uuid' as const },
        nullable: fk.nullable ?? false,
        primaryKey: false,
        unique: false,
        autoIncrement: false,
        hasDefault: false,
        foreignKey: { targetTable: fk.target, targetColumn: 'id' },
      })),
    ],
  };
}

function makeSchema(tables: readonly TableMeta[]): SchemaMeta {
  return { tables: new Map(tables.map((t) => [t.name, t])) };
}

describe('topologicalSort', () => {
  it('orders multi-level relational schemas with parents before children', () => {
    const schema = makeSchema([
      makeTable('order_items', [
        { col: 'order_id', target: 'orders' },
        { col: 'product_id', target: 'products' },
      ]),
      makeTable('orders', [
        { col: 'org_id', target: 'organizations' },
        { col: 'user_id', target: 'users' },
      ]),
      makeTable('products', [{ col: 'org_id', target: 'organizations' }]),
      makeTable('users', [{ col: 'org_id', target: 'organizations' }]),
      makeTable('organizations', [{ col: 'plan_id', target: 'plans' }]),
      makeTable('plans'),
    ]);

    const result = topologicalSort(schema);
    expect(result.levels).toEqual([
      ['plans'],
      ['organizations'],
      ['products', 'users'],
      ['orders'],
      ['order_items'],
    ]);
    expect(result.order).toEqual([
      'plans',
      'organizations',
      'products',
      'users',
      'orders',
      'order_items',
    ]);
    expect(result.deferredFkEdges).toEqual([]);
    expect(result.cycles).toEqual([]);
  });

  it('handles nullable self-references safely and reports non-nullable self-references', () => {
    const nullableSchema = makeSchema([
      makeTable('employees', [{ col: 'manager_id', target: 'employees', nullable: true }]),
    ]);
    const res = topologicalSort(nullableSchema);
    expect(res.order).toEqual(['employees']);
    expect(res.selfReferences).toEqual([
      { table: 'employees', column: 'manager_id', nullable: true },
    ]);
    expect(res.deferredFkEdges).toEqual([
      {
        table: 'employees',
        column: 'manager_id',
        propertyName: 'manager_id',
        targetTable: 'employees',
        nullable: true,
      },
    ]);
    expect(res.cycles).toEqual([]);

    const nonNullableSchema = makeSchema([
      makeTable('broken', [{ col: 'parent_id', target: 'broken', nullable: false }]),
    ]);
    const tolerant = topologicalSort(nonNullableSchema);
    expect(tolerant.order).toEqual(['broken']);
    expect(tolerant.cycles).toEqual([['broken', 'broken']]);
    expect(() =>
      topologicalSort(nonNullableSchema, undefined, { strictCycles: true }),
    ).toThrowError(SchemaCycleError);
  });

  it('breaks multi-table nullable FK cycles cleanly without reporting a non-nullable cycle', () => {
    const schema = makeSchema([
      makeTable('organizations', [{ col: 'owner_id', target: 'users', nullable: true }]),
      makeTable('users', [{ col: 'org_id', target: 'organizations', nullable: false }]),
    ]);

    const res = topologicalSort(schema);
    expect(res.order).toEqual(['organizations', 'users']);
    expect(res.cycles).toEqual([]);
    expect(res.deferredFkEdges).toEqual([
      {
        table: 'organizations',
        column: 'owner_id',
        propertyName: 'owner_id',
        targetTable: 'users',
        nullable: true,
      },
    ]);
  });

  it('breaks non-nullable cross-table FK cycles deterministically and throws in strictCycles mode', () => {
    const schema = makeSchema([
      makeTable('a', [{ col: 'b_id', target: 'b' }]),
      makeTable('b', [{ col: 'a_id', target: 'a' }]),
    ]);

    const tolerant = topologicalSort(schema);
    expect(tolerant.order).toEqual(['a', 'b']);
    expect(tolerant.cycles).toHaveLength(1);
    expect(tolerant.cycles[0]?.[0]).toBe(tolerant.cycles[0]?.[tolerant.cycles[0].length - 1]);
    expect(tolerant.cycles[0]).toContain('a');
    expect(tolerant.cycles[0]).toContain('b');

    try {
      topologicalSort(schema, undefined, { strictCycles: true });
      expect.unreachable('Should have thrown SchemaCycleError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaCycleError);
      const cycle = (err as SchemaCycleError).cycle;
      expect(cycle[0]).toBe(cycle[cycle.length - 1]);
      expect(cycle).toContain('a');
      expect(cycle).toContain('b');
    }
  });

  it('supports sorting a subset of tables', () => {
    const schema = makeSchema([
      makeTable('plans'),
      makeTable('organizations', [{ col: 'plan_id', target: 'plans' }]),
      makeTable('users', [{ col: 'org_id', target: 'organizations' }]),
    ]);

    const res = topologicalSort(schema, ['users', 'organizations']);
    expect(res.order).toEqual(['organizations', 'users']);
  });
});
