import { sql } from 'drizzle-orm';
import { serial as mysqlSerial, mysqlTable } from 'drizzle-orm/mysql-core';
import {
  boolean,
  halfvec,
  jsonb,
  numeric,
  check as pgCheck,
  customType as pgCustomType,
  pgEnum,
  integer as pgInt,
  primaryKey as pgPk,
  pgSchema,
  serial as pgSerial,
  pgTable,
  text as pgText,
  timestamp as pgTimestamp,
  unique as pgUnique,
  varchar as pgVarchar,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import {
  check as sqliteCheck,
  integer as sqliteInt,
  real as sqliteReal,
  sqliteTable,
  text as sqliteText,
} from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { extractDrizzleSchema, getDrizzleTableName } from './index.ts';

describe('extractDrizzleSchema', () => {
  it('extracts PostgreSQL tables, enums, serials, FKs, composite PKs, and uniques', () => {
    const roleEnum = pgEnum('user_role', ['owner', 'admin', 'member']);

    const orgs = pgTable('organizations', {
      id: uuid('id').primaryKey().defaultRandom(),
      slug: pgVarchar('slug', { length: 64 }).notNull().unique(),
      budget: numeric('budget', { precision: 10, scale: 2 }),
      active: boolean('active').notNull().default(true),
      metadata: jsonb('metadata'),
      createdAt: pgTimestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    });

    const plans = pgTable('plans', {
      id: pgSerial('id').primaryKey(),
      name: pgText('name').notNull(),
    });

    const memberships = pgTable(
      'org_memberships',
      {
        orgId: uuid('org_id')
          .notNull()
          .references(() => orgs.id),
        planId: pgInt('plan_id')
          .notNull()
          .references(() => plans.id),
        role: roleEnum('role').notNull().default('member'),
      },
      (t) => [pgPk({ columns: [t.orgId, t.planId] }), pgUnique().on(t.orgId, t.role)],
    );

    const extracted = extractDrizzleSchema({
      roleEnum,
      orgs,
      plans,
      memberships,
      nonTableHelper: 42,
    });

    expect(extracted.dialect).toBe('postgresql');
    expect(getDrizzleTableName(orgs)).toBe('organizations');
    expect(extracted.schema.tables.size).toBe(3);

    const orgMeta = extracted.schema.tables.get('organizations');
    expect(orgMeta).toBeDefined();
    const slugCol = orgMeta?.columns.find((c) => c.propertyName === 'slug');
    expect(slugCol).toMatchObject({
      name: 'slug',
      dataType: { kind: 'string', maxLength: 64 },
      nullable: false,
      unique: true,
    });

    const createdAtCol = orgMeta?.columns.find((c) => c.propertyName === 'createdAt');
    expect(createdAtCol).toMatchObject({
      name: 'created_at',
      dataType: { kind: 'datetime', timezone: true },
      hasDefault: true,
    });

    const planIdCol = extracted.schema.tables
      .get('plans')
      ?.columns.find((c) => c.propertyName === 'id');
    expect(planIdCol).toMatchObject({
      primaryKey: true,
      autoIncrement: true,
      dataType: { kind: 'integer', bytes: 4 },
    });

    const memMeta = extracted.schema.tables.get('org_memberships');
    expect(memMeta?.compositePrimaryKey).toEqual(['org_id', 'plan_id']);
    expect(memMeta?.compositeUniqueKeys).toEqual([['org_id', 'role']]);
    expect(memMeta?.columns.find((c) => c.propertyName === 'orgId')?.foreignKey).toEqual({
      targetTable: 'organizations',
      targetColumn: 'id',
    });
    expect(memMeta?.columns.find((c) => c.propertyName === 'role')?.dataType).toEqual({
      kind: 'enum',
      variants: ['owner', 'admin', 'member'],
    });
  });

  it('extracts SQLite tables with timestamp_ms, boolean, enums, reals, and autoIncrement', () => {
    const users = sqliteTable('users', {
      id: sqliteInt('id').primaryKey({ autoIncrement: true }),
      email: sqliteText('email').notNull().unique(),
      status: sqliteText('status', { enum: ['active', 'suspended'] }).notNull(),
      score: sqliteReal('score'),
      isAdmin: sqliteInt('is_admin', { mode: 'boolean' }).notNull(),
      createdAt: sqliteInt('created_at', { mode: 'timestamp_ms' }).notNull(),
    });

    const extracted = extractDrizzleSchema({ users });
    expect(extracted.dialect).toBe('sqlite');

    const meta = extracted.schema.tables.get('users');
    expect(meta?.columns.find((c) => c.name === 'id')?.autoIncrement).toBe(true);
    expect(meta?.columns.find((c) => c.name === 'status')?.dataType).toEqual({
      kind: 'enum',
      variants: ['active', 'suspended'],
    });
    expect(meta?.columns.find((c) => c.name === 'score')?.dataType).toMatchObject({
      kind: 'decimal',
    });
    expect(meta?.columns.find((c) => c.propertyName === 'isAdmin')?.dataType).toEqual({
      kind: 'boolean',
    });
    expect(meta?.columns.find((c) => c.propertyName === 'createdAt')?.dataType).toMatchObject({
      kind: 'datetime',
    });
  });

  it('rejects MySQL tables with a clear message', () => {
    const items = mysqlTable('items', { id: mysqlSerial('id').primaryKey() });
    expect(() => extractDrizzleSchema({ items })).toThrow(/not a Postgres or SQLite table/);
  });

  it('keeps same-named tables in different Postgres schemas apart', () => {
    const authUsers = pgSchema('auth').table('users', { id: uuid('id').primaryKey() });
    const users = pgTable('users', {
      id: uuid('id').primaryKey(),
      authId: uuid('auth_id').references(() => authUsers.id),
    });
    const { schema } = extractDrizzleSchema({ authUsers, users });
    expect([...schema.tables.keys()]).toEqual(['auth.users', 'users']);
    expect(schema.tables.get('auth.users')?.baseName).toBe('users');
    expect(schema.tables.get('users')?.columns[1]?.foreignKey?.targetTable).toBe('auth.users');
  });

  it('extracts pgvector columns with their dimensions', () => {
    const custom = pgCustomType<{ data: number[] }>({ dataType: () => 'vector(4)' });
    const docs = pgTable('docs', {
      embedding: vector('embedding', { dimensions: 1536 }).notNull(),
      half: halfvec('half', { dimensions: 8 }).notNull(),
      custom: custom('custom').notNull(),
      history: vector('history', { dimensions: 3 }).array().notNull(),
    });
    const { schema } = extractDrizzleSchema({ docs });
    expect(schema.tables.get('docs')?.columns.map((c) => c.dataType)).toEqual([
      { kind: 'vector', dimensions: 1536 },
      { kind: 'vector', dimensions: 8 },
      { kind: 'vector', dimensions: 4 },
      { kind: 'array', element: { kind: 'vector', dimensions: 3 } },
    ]);
  });

  it('extracts array columns with their element type', () => {
    const mood = pgEnum('mood', ['happy', 'sad']);
    const posts = pgTable('posts', {
      tags: pgText('tags').array().notNull(),
      moods: mood('moods').array().notNull(),
      scores: pgInt('scores').array().notNull(),
    });
    const { schema } = extractDrizzleSchema({ posts });
    expect(schema.tables.get('posts')?.columns.map((c) => c.dataType)).toMatchObject([
      { kind: 'array', element: { kind: 'string' } },
      { kind: 'array', element: { kind: 'enum', variants: ['happy', 'sad'] } },
      { kind: 'array', element: { kind: 'integer' } },
    ]);
  });

  it('extracts SQL check() IN (...) enum constraints while ignoring non-enum checks', () => {
    const photos = sqliteTable(
      'photos',
      {
        id: sqliteText('id').primaryKey(),
        kind: sqliteText('kind').notNull(),
        status: sqliteText('status').notNull(),
        email: sqliteText('email').notNull(),
      },
      (t) => [
        sqliteCheck('kind_chk', sql`${t.kind} IN ('main', 'side')`),
        sqliteCheck('status_chk', sql`status IN ('draft', 'published', 'archived')`),
        sqliteCheck('email_lower_chk', sql`email = lower(email)`),
      ],
    );

    const extracted = extractDrizzleSchema({ photos });
    const meta = extracted.schema.tables.get('photos');
    expect(meta?.columns.find((c) => c.name === 'kind')?.dataType).toEqual({
      kind: 'enum',
      variants: ['main', 'side'],
    });
    expect(meta?.columns.find((c) => c.name === 'status')?.dataType).toEqual({
      kind: 'enum',
      variants: ['draft', 'published', 'archived'],
    });
    expect(meta?.columns.find((c) => c.name === 'email')?.dataType).toEqual({
      kind: 'string',
      maxLength: undefined,
    });
  });

  it('marks Postgres numeric/decimal string-mode columns with asString: true', () => {
    const invoices = pgTable('invoices', {
      id: uuid('id').primaryKey(),
      total: numeric('total', { precision: 12, scale: 2 }).notNull(),
      score: numeric('score', { precision: 5, scale: 2, mode: 'number' }).notNull(),
    });

    const extracted = extractDrizzleSchema({ invoices });
    const meta = extracted.schema.tables.get('invoices');
    expect(meta?.columns.find((c) => c.name === 'total')?.dataType).toEqual({
      kind: 'decimal',
      precision: 12,
      scale: 2,
      asString: true,
    });
    expect(meta?.columns.find((c) => c.name === 'score')?.dataType).toEqual({
      kind: 'decimal',
      precision: 5,
      scale: 2,
      // Drizzle before 0.41 has no number mode, so the column still takes strings
      ...(invoices.score.dataType === ('string' as string) ? { asString: true } : {}),
    });
  });

  it('extracts literal default values while ignoring SQL expression defaults', () => {
    const accounts = pgTable('accounts', {
      id: uuid('id').primaryKey(),
      role: pgText('role').notNull().default('member'),
      retries: pgInt('retries').notNull().default(0),
      createdAt: pgTimestamp('created_at').notNull().defaultNow(),
    });

    const extracted = extractDrizzleSchema({ accounts });
    const meta = extracted.schema.tables.get('accounts');
    expect(meta?.columns.find((c) => c.name === 'role')?.defaultValue).toBe('member');
    expect(meta?.columns.find((c) => c.name === 'retries')?.defaultValue).toBe(0);
    expect(meta?.columns.find((c) => c.name === 'created_at')?.defaultValue).toBeUndefined();
    expect(meta?.columns.find((c) => c.name === 'created_at')?.hasDefault).toBe(true);
  });

  it('extracts SQL CHECK equality/range/jsonb_typeof hints and customType SQL types', () => {
    const bytea = pgCustomType<{ data: Buffer; driverData: Buffer }>({
      dataType: () => 'bytea',
    });

    const items = pgTable(
      'indexed_items',
      {
        id: pgInt('id').primaryKey(),
        direction: pgText('direction').notNull(),
        dimensions: pgInt('dimensions').notNull(),
        revision: pgInt('revision').notNull(),
        messages: jsonb('messages').notNull().default([]),
        digest: bytea('digest').notNull(),
      },
      (t) => [
        pgCheck('singleton_id', sql`${t.id} = 1`),
        pgCheck('fixed_direction', sql`${t.direction} = 'inbound'`),
        pgCheck('dimensions_range', sql`${t.dimensions} BETWEEN 1 AND 2000`),
        pgCheck('positive_revision', sql`${t.revision} > 0`),
        pgCheck('messages_array', sql`jsonb_typeof(${t.messages}) = 'array'`),
      ],
    );

    const extracted = extractDrizzleSchema({ items });
    const meta = extracted.schema.tables.get('indexed_items');
    expect(meta?.columns.find((c) => c.name === 'id')?.dataType).toMatchObject({
      kind: 'integer',
      min: 1,
      max: 1,
    });
    expect(meta?.columns.find((c) => c.name === 'direction')?.dataType).toEqual({
      kind: 'enum',
      variants: ['inbound'],
    });
    expect(meta?.columns.find((c) => c.name === 'dimensions')?.dataType).toMatchObject({
      kind: 'integer',
      min: 1,
      max: 2000,
    });
    expect(meta?.columns.find((c) => c.name === 'revision')?.dataType).toMatchObject({
      kind: 'integer',
      min: 1,
    });
    expect(meta?.columns.find((c) => c.name === 'messages')?.dataType).toEqual({
      kind: 'json',
      shape: 'array',
    });
    expect(meta?.columns.find((c) => c.name === 'digest')?.dataType).toEqual({
      kind: 'binary',
    });
  });

  it('rejects mixed dialects or empty schema input', () => {
    const pg = pgTable('a', { id: pgInt('id').primaryKey() });
    const sq = sqliteTable('b', { id: sqliteInt('id').primaryKey() });

    expect(() => extractDrizzleSchema({ pg, sq })).toThrow(/Mixed Drizzle dialects/);
    expect(() => extractDrizzleSchema({})).toThrow(/No Drizzle tables/);
  });
});
