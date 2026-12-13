import { describe, expect, it } from 'vitest';
import { defineDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import { createFactoryRegistry } from '../factory/types.ts';
import type { ColumnMeta, SchemaMeta, TableMeta } from '../schema/types.ts';
import { createCellFaker, DEFAULT_REFERENCE_DATE } from '../seed/prng.ts';
import { normalizeIdentifierTokens, resolveBuiltinRule } from './infer.ts';
import { inspectSchema } from './inspect.ts';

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

describe('normalizeIdentifierTokens', () => {
  it('splits camelCase, snake_case, and acronyms consistently', () => {
    expect(normalizeIdentifierTokens('firstName')).toEqual(['first', 'name']);
    expect(normalizeIdentifierTokens('first_name')).toEqual(['first', 'name']);
    expect(normalizeIdentifierTokens('avatarURL')).toEqual(['avatar', 'url']);
    expect(normalizeIdentifierTokens('orgId')).toEqual(['org', 'id']);
  });
});

describe('resolveBuiltinRule coherent row heuristics', () => {
  const now = new Date(DEFAULT_REFERENCE_DATE.getTime());
  const faker = createCellFaker(42, now);

  it('chooses table-aware names for organizations, users, and products', () => {
    const orgName = col({ name: 'name' });
    const userName = col({ name: 'name' });
    const productName = col({ name: 'name' });
    const orgs = makeTable('organizations', [orgName]);
    const users = makeTable('users', [userName]);
    const products = makeTable('products', [productName]);

    expect(resolveBuiltinRule(orgs, orgName).reason).toContain('company name');
    expect(resolveBuiltinRule(users, userName).reason).toContain('person full name');
    expect(resolveBuiltinRule(products, productName).reason).toContain('product name');
  });

  it('derives fullName, email, username, and slug coherently from sibling columns and salts collisions', () => {
    const fullNameCol = col({ name: 'full_name', propertyName: 'fullName' });
    const emailCol = col({
      name: 'email',
      unique: true,
      dataType: { kind: 'string', maxLength: 32 },
    });
    const users = makeTable('users', [
      col({ name: 'first_name', propertyName: 'firstName' }),
      col({ name: 'last_name', propertyName: 'lastName' }),
      fullNameCol,
      emailCol,
      col({ name: 'username', unique: true }),
    ]);

    const row = { firstName: 'Ada', lastName: 'Lovelace' };

    const fullName = resolveBuiltinRule(users, fullNameCol).generate({
      faker,
      now,
      row,
      table: users,
      column: fullNameCol,
      attempt: 0,
    });
    expect(fullName).toBe('Ada Lovelace');

    const email0 = resolveBuiltinRule(users, emailCol).generate({
      faker: createCellFaker(7, now),
      now,
      row,
      table: users,
      column: emailCol,
      attempt: 0,
    }) as string;
    const email1 = resolveBuiltinRule(users, emailCol).generate({
      faker: createCellFaker(7, now),
      now,
      row,
      table: users,
      column: emailCol,
      attempt: 1,
    }) as string;

    expect(email0).toMatch(/^ada\.lovelace@/);
    expect(email1).toContain('.1@');
    expect(email1.length).toBeLessThanOrEqual(32);
    expect(email1).not.toBe(email0);

    const slugCol = col({
      name: 'slug',
      unique: true,
      dataType: { kind: 'string', maxLength: 16 },
    });
    const posts = makeTable('posts', [col({ name: 'title' }), slugCol]);
    const slug0 = resolveBuiltinRule(posts, slugCol).generate({
      faker,
      now,
      row: { title: 'Hello World Guide!' },
      table: posts,
      column: slugCol,
      attempt: 0,
    });
    const slug2 = resolveBuiltinRule(posts, slugCol).generate({
      faker,
      now,
      row: { title: 'Hello World Guide!' },
      table: posts,
      column: slugCol,
      attempt: 2,
    }) as string;

    expect(slug0).toBe('hello-world-guid');
    expect(slug2).toBe('hello-world-gu-2');
    expect(slug2.length).toBeLessThanOrEqual(16);
  });

  it('keeps temporal ranges and lifecycle status timestamps coherent', () => {
    const updatedAtCol = col({
      name: 'updated_at',
      propertyName: 'updatedAt',
      dataType: { kind: 'datetime' },
    });
    const endsAtCol = col({
      name: 'ends_at',
      propertyName: 'endsAt',
      dataType: { kind: 'datetime' },
    });
    const endDateCol = col({
      name: 'end_date',
      propertyName: 'endDate',
      dataType: { kind: 'date' },
    });
    const completedAtCol = col({
      name: 'completed_at',
      propertyName: 'completedAt',
      dataType: { kind: 'datetime' },
      nullable: true,
    });

    const events = makeTable('events', [
      col({ name: 'created_at', propertyName: 'createdAt', dataType: { kind: 'datetime' } }),
      updatedAtCol,
      col({ name: 'starts_at', propertyName: 'startsAt', dataType: { kind: 'datetime' } }),
      endsAtCol,
      col({ name: 'start_date', propertyName: 'startDate', dataType: { kind: 'date' } }),
      endDateCol,
      col({
        name: 'status',
        dataType: { kind: 'enum', variants: ['pending', 'completed'] },
      }),
      completedAtCol,
    ]);

    const createdAt = new Date('2024-06-01T10:00:00.000Z');
    const startsAt = new Date('2024-07-01T10:00:00.000Z');

    const updatedAt = resolveBuiltinRule(events, updatedAtCol).generate({
      faker,
      now,
      row: { createdAt },
      table: events,
      column: updatedAtCol,
      attempt: 0,
    }) as Date;
    expect(updatedAt.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());

    const endsAt = resolveBuiltinRule(events, endsAtCol).generate({
      faker,
      now,
      row: { startsAt },
      table: events,
      column: endsAtCol,
      attempt: 0,
    }) as Date;
    expect(endsAt.getTime()).toBeGreaterThan(startsAt.getTime());

    const endDate = resolveBuiltinRule(events, endDateCol).generate({
      faker,
      now,
      row: { startDate: '2024-07-01' },
      table: events,
      column: endDateCol,
      attempt: 0,
    }) as string;
    expect(endDate > '2024-07-01').toBe(true);

    const completedPending = resolveBuiltinRule(events, completedAtCol).generate({
      faker,
      now,
      row: { status: 'pending', createdAt },
      table: events,
      column: completedAtCol,
      attempt: 0,
    });
    expect(completedPending).toBeNull();

    const completedDone = resolveBuiltinRule(events, completedAtCol).generate({
      faker,
      now,
      row: { status: 'completed', createdAt },
      table: events,
      column: completedAtCol,
      attempt: 0,
    }) as Date;
    expect(completedDone).toBeInstanceOf(Date);
    expect(completedDone.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());
  });
});

describe('inspectSchema', () => {
  it('follows factory -> matcher -> dataset -> builtin precedence and flags ambiguous domain columns as low confidence', () => {
    const organizations = makeTable('organizations', [
      col({ name: 'id', primaryKey: true }),
      col({ name: 'name' }),
      col({ name: 'city' }),
      col({ name: 'price_cents', propertyName: 'priceCents', dataType: { kind: 'integer' } }),
      col({ name: 'gstin' }),
      col({ name: 'code' }),
    ]);

    const schema: SchemaMeta = {
      dialect: 'sqlite',
      tables: new Map([['organizations', organizations]]),
    };

    const factories = createFactoryRegistry([
      {
        tableName: 'organizations',
        columns: { name: 'Acme' },
        traits: {},
        activeTraits: [],
      },
    ]);

    const matchers: ColumnMatcher[] = [
      { match: /Cents$/, generate: () => 1000, name: 'money-cents' },
    ];

    const datasets = [
      defineDataset({
        name: 'org-geo',
        fields: { city: 'city' },
        records: [{ city: 'Chennai' }],
      }),
    ];

    const report = inspectSchema(schema, { factories, matchers, datasets });

    expect(report.totalColumns).toBe(6);
    expect(report.highConfidenceCount).toBe(4);
    expect(report.lowConfidenceCount).toBe(2);

    const firstTable = report.tables[0];
    expect(firstTable).toBeDefined();
    const byCol = new Map((firstTable?.columns ?? []).map((c) => [c.column, c]));
    expect(byCol.get('id')?.source).toBe('heuristic');
    expect(byCol.get('name')?.source).toBe('factory');
    expect(byCol.get('priceCents')?.source).toBe('matcher');
    expect(byCol.get('city')?.source).toBe('dataset');
    expect(byCol.get('gstin')).toMatchObject({ source: 'sql_fallback', confidence: 'low' });
    expect(byCol.get('code')).toMatchObject({ source: 'sql_fallback', confidence: 'low' });
    expect(report.lowConfidenceColumns.map((c) => c.column)).toEqual(['gstin', 'code']);
  });
});
