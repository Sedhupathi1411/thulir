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

describe('column defaults', () => {
  it.each<[string, ColumnDataType, string | number | boolean]>([
    ['role', role, 'member'],
    ['role', { kind: 'string' }, 'member'],
    ['is_active', { kind: 'boolean' }, true],
    ['is_admin', { kind: 'boolean' }, false],
    ['seats', { kind: 'integer' }, 5],
  ])('are used for %s', (name, dataType, defaultValue) => {
    const col = column(name, dataType, { defaultValue });
    expect(reason(col)).toBe(`column default (${JSON.stringify(defaultValue)})`);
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
