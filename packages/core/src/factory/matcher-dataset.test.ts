import { describe, expect, it } from 'vitest';
import type { ColumnMeta, TableMeta } from '../schema/types.ts';
import { defineDataset, matchDataset } from './dataset.ts';
import { type ColumnMatcher, matchColumn } from './matcher.ts';

function makeColumn(overrides: Partial<ColumnMeta> & { name: string }): ColumnMeta {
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

describe('matchColumn', () => {
  const priceCol = makeColumn({
    name: 'price_cents',
    propertyName: 'priceCents',
    dataType: { kind: 'integer' },
  });
  const deletedCol = makeColumn({
    name: 'deleted_at',
    propertyName: 'deletedAt',
    dataType: { kind: 'datetime' },
    nullable: true,
  });
  const ordersTable = makeTable('orders', [priceCol, deletedCol]);

  it('matches exact propertyName, exact SQL name, RegExp (including /g), and predicate', () => {
    const statefulRegex = /Cents$/g;
    const matchers: ColumnMatcher[] = [
      { match: 'deleted_at', generate: () => null, name: 'sql-name' },
      { match: statefulRegex, generate: () => 500, name: 'cents-regex' },
      {
        match: (col, tbl) => tbl.name === 'orders' && col.propertyName === 'priceCents',
        generate: () => 999,
        name: 'predicate',
      },
    ];

    expect(matchColumn(ordersTable, deletedCol, matchers)?.name).toBe('sql-name');
    // Stateful /g regex must match reliably across repeated calls
    expect(matchColumn(ordersTable, priceCol, matchers)?.name).toBe('cents-regex');
    expect(matchColumn(ordersTable, priceCol, matchers)?.name).toBe('cents-regex');
    expect(matchColumn(ordersTable, priceCol, [matchers[2] as ColumnMatcher])?.name).toBe(
      'predicate',
    );
  });

  it('returns the first matching rule in registration order', () => {
    const matchers: ColumnMatcher[] = [
      { match: 'priceCents', generate: () => 100, name: 'exact' },
      { match: /Cents$/, generate: () => 200, name: 'regex' },
    ];
    expect(matchColumn(ordersTable, priceCol, matchers)?.name).toBe('exact');
  });
});

describe('defineDataset & matchDataset', () => {
  const cityCol = makeColumn({ name: 'city', propertyName: 'city' });
  const countryCol = makeColumn({ name: 'country_code', propertyName: 'countryCode' });
  const orgsTable = makeTable('organizations', [countryCol, cityCol]);
  const usersTable = makeTable('users', [cityCol]);

  it('validates dataset options', () => {
    expect(() =>
      defineDataset({ name: '', fields: { city: 'city' }, records: [{ city: 'BLR' }] }),
    ).toThrow(/non-empty "name"/);

    expect(() =>
      defineDataset({ name: 'empty-fields', fields: {}, records: [{ city: 'BLR' }] }),
    ).toThrow(/at least one field/);

    expect(() =>
      defineDataset({ name: 'empty-records', fields: { city: 'city' }, records: [] }),
    ).toThrow(/empty "records"/);
  });

  it('matches single pattern, pattern arrays, and table-scoped predicates', () => {
    const geo = defineDataset({
      name: 'geo',
      fields: {
        countryCode: ['countryCode', 'country_code'],
        city: (col, tbl) => tbl.name === 'organizations' && col.name === 'city',
      },
      records: [{ countryCode: 'IN', city: 'Bengaluru' }],
    });

    expect(matchDataset(orgsTable, countryCol, [geo])).toEqual({
      dataset: geo,
      fieldKey: 'countryCode',
    });
    expect(matchDataset(orgsTable, cityCol, [geo])).toEqual({
      dataset: geo,
      fieldKey: 'city',
    });
    // Table-scoped predicate must not leak onto users.city
    expect(matchDataset(usersTable, cityCol, [geo])).toBeUndefined();
  });
});
