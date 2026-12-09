import type { Faker } from '@faker-js/faker';
import type { ColumnDataType, ColumnMeta, TableMeta } from '../schema/types.ts';

export type InferenceConfidence = 'high' | 'low';

export type InferenceSource =
  | 'override'
  | 'factory'
  | 'matcher'
  | 'dataset'
  | 'foreign_key'
  | 'enum'
  | 'heuristic'
  | 'sql_fallback';

export type BuiltinInferenceSource = 'foreign_key' | 'enum' | 'heuristic' | 'sql_fallback';

export interface InferContext {
  readonly faker: Faker;
  readonly now: Date;
  readonly row: Readonly<Record<string, unknown>>;
  readonly table: TableMeta;
  readonly column: ColumnMeta;
  readonly attempt: number;
}

export interface InferredColumnRule {
  readonly confidence: InferenceConfidence;
  readonly source: BuiltinInferenceSource;
  readonly reason: string;
  readonly generate: (ctx: InferContext) => unknown;
}

function clampString(value: string, maxLength?: number): string {
  if (maxLength !== undefined && maxLength > 0 && value.length > maxLength) {
    return value.slice(0, maxLength);
  }
  return value;
}

function generateSqlFallback(dataType: ColumnDataType, ctx: InferContext): unknown {
  const { faker, attempt } = ctx;

  switch (dataType.kind) {
    case 'uuid':
      return faker.string.uuid();
    case 'enum':
      return faker.helpers.arrayElement(dataType.variants);
    case 'boolean':
      return faker.datatype.boolean();
    case 'integer': {
      const maxByBytes = dataType.bytes === 1 ? 100 : dataType.bytes === 2 ? 10_000 : 100_000;
      const min = dataType.unsigned ? 0 : 1;
      return faker.number.int({ min, max: maxByBytes });
    }
    case 'decimal': {
      const scale = dataType.scale ?? 2;
      return faker.number.float({ min: 1, max: 10_000, fractionDigits: scale });
    }
    case 'string': {
      const raw = attempt > 0 ? `${faker.word.sample()}_${attempt}` : faker.lorem.words(2);
      return clampString(raw, dataType.maxLength);
    }
    case 'datetime':
      return faker.date.past({ years: 1 });
    case 'date':
      return faker.date.past({ years: 1 }).toISOString().slice(0, 10);
    case 'time':
      return faker.date.past({ years: 1 }).toISOString().slice(11, 19);
    case 'json':
      return { value: faker.word.sample() };
    case 'binary':
      return new Uint8Array([faker.number.int({ min: 0, max: 255 })]);
    case 'array':
      return [generateSqlFallback(dataType.element, ctx)];
    case 'unknown':
      return faker.string.alphanumeric(8);
  }
}

/**
 * Resolves the built-in heuristic or SQL type fallback rule for a column.
 * Shared by both runtime datagen and static `inspectSchema` so they never drift.
 */
export function resolveBuiltinRule(_table: TableMeta, column: ColumnMeta): InferredColumnRule {
  if (column.foreignKey) {
    return {
      confidence: 'high',
      source: 'foreign_key',
      reason: `FK -> ${column.foreignKey.targetTable}.${column.foreignKey.targetColumn}`,
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  if (column.dataType.kind === 'enum') {
    return {
      confidence: 'high',
      source: 'enum',
      reason: `enum(${column.dataType.variants.join(' | ')})`,
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  if (column.primaryKey && (column.dataType.kind === 'uuid' || column.dataType.kind === 'string')) {
    const maxLength = column.dataType.kind === 'string' ? column.dataType.maxLength : undefined;
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'primary key deterministic UUID',
      generate: ({ faker }) => clampString(faker.string.uuid(), maxLength),
    };
  }

  if (column.nullable) {
    const lower = column.propertyName.toLowerCase();
    if (lower === 'deletedat' || lower === 'archivedat') {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'nullable soft-delete timestamp defaults to null',
        generate: () => null,
      };
    }
  }

  return {
    confidence: 'low',
    source: 'sql_fallback',
    reason: `generic ${column.dataType.kind} fallback`,
    generate: (ctx) => generateSqlFallback(column.dataType, ctx),
  };
}

export function inferColumnValue(table: TableMeta, column: ColumnMeta, ctx: InferContext): unknown {
  return resolveBuiltinRule(table, column).generate(ctx);
}
