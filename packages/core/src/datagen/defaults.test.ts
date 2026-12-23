import { describe, expect, it } from 'vitest';
import type { ColumnDataType, ColumnMeta, TableMeta } from '../schema/types.ts';
import { createCellFaker } from '../seed/prng.ts';
import { resolveBuiltinRule } from './infer.ts';

const column = (
  name: string,
  dataType: ColumnDataType,
  extra: Partial<ColumnMeta> = {},
): ColumnMeta => ({
  name,
  propertyName: name,
  dataType,
  nullable: false,
  primaryKey: false,
  unique: false,
  autoIncrement: false,
  hasDefault: extra.defaultValue !== undefined,
  ...extra,
});
const reason = (col: ColumnMeta, table: Partial<TableMeta> = {}) =>
  resolveBuiltinRule({ name: 'users', columns: [col], ...table }, col).reason;

const role: ColumnDataType = { kind: 'enum', variants: ['admin', 'member'] };

/** How many of 1000 rows get each value. */
const countValues = (col: ColumnMeta) => {
  const rule = resolveBuiltinRule({ name: 'users', columns: [col] }, col);
  const counts = new Map<unknown, number>();
  for (let seed = 0; seed < 1000; seed++) {
    const value = rule.generate({ faker: createCellFaker(seed * 7919), attempt: 0 } as never);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
};

describe('column defaults', () => {
  it.each<[string, ColumnDataType, string | number | boolean, number]>([
    ['role', role, 'member', 700],
    ['role', { kind: 'string' }, 'member', 700],
    ['status', { kind: 'string' }, 'pending', 700],
    ['is_active', { kind: 'boolean' }, true, 850],
    ['is_admin', { kind: 'boolean' }, false, 850],
    ['seats', { kind: 'integer' }, 5, 700],
  ])('are the most common value of %s, not the only one', (name, dataType, value, expected) => {
    const counts = countValues(column(name, dataType, { defaultValue: value }));
    expect(counts.get(value)).toBeGreaterThan(expected - 60);
    expect(counts.get(value)).toBeLessThan(expected + 60);
    expect(counts.size).toBeGreaterThan(1);
  });

  it.each<[string, ColumnDataType, string | number | boolean]>([
    ['currency', { kind: 'string' }, 'USD'],
    ['status', { kind: 'string' }, 'queued'],
    ['level', { kind: 'enum', variants: ['basic'] }, 'basic'],
    ['is_deleted', { kind: 'boolean' }, false],
  ])('are the only value of %s when others might be wrong', (name, dataType, value) => {
    const counts = countValues(column(name, dataType, { defaultValue: value }));
    expect([...counts.keys()]).toEqual([value]);
  });

  it.each<[string, ColumnDataType, string | number]>([
    ['title', { kind: 'string' }, ''],
    ['total_cents', { kind: 'integer' }, 0],
    ['price', { kind: 'decimal', asString: true }, '0.00'],
    ['created_at', { kind: 'string' }, 'CURRENT_TIMESTAMP'],
    ['role', role, 'owner'],
  ])('are not used for %s when they are no real value', (name, dataType, defaultValue) => {
    expect(reason(column(name, dataType, { defaultValue }))).not.toContain('column default');
  });

  it('are not used where rows have to differ', () => {
    const col = column('role', role, { defaultValue: 'member' });
    expect(reason({ ...col, unique: true })).toContain('enum');
    expect(reason(col, { compositeUniqueKeys: [['org_id', 'role']] })).toContain('enum');
  });
});

it('orders a few of something but stocks many', () => {
  const most = (table: string, name: string) => {
    const col = column(name, { kind: 'integer' });
    const meta: TableMeta = { name: table, columns: [col] };
    const values = Array.from({ length: 200 }, (_, seed) =>
      Number(resolveBuiltinRule(meta, col).generate({ faker: createCellFaker(seed) } as never)),
    );
    return Math.max(...values);
  };
  expect(most('order_items', 'quantity')).toBe(5);
  expect(most('inventory', 'quantity')).toBeGreaterThan(20);
  expect(most('products', 'stock_quantity')).toBeGreaterThan(20);
});
