import type { ColumnDataType, ColumnMeta, ForeignKeyMeta, TableMeta } from '../schema/types.ts';
import { resolveBooleanHeuristic } from './heuristics/boolean.ts';
import { resolveCommonHeuristic, singularize } from './heuristics/common.ts';
import { resolveContentHeuristic } from './heuristics/content.ts';
import { generateSqlFallback } from './heuristics/fallback.ts';
import { resolveIdentityHeuristic } from './heuristics/identity.ts';
import { resolveLocationHeuristic } from './heuristics/location.ts';
import { resolveNumericHeuristic } from './heuristics/numeric.ts';
import { resolveStringTemporalHeuristic, resolveTemporalHeuristic } from './heuristics/temporal.ts';
import type { HeuristicInput, InferContext, InferredColumnRule } from './heuristics/types.ts';
import {
  clampString,
  matchesExactOrSuffix,
  normalizedColumnKey,
  normalizeIdentifierTokens,
} from './heuristics/utils.ts';
import { resolveWebHeuristic } from './heuristics/web.ts';

export type {
  BuiltinInferenceSource,
  InferContext,
  InferenceConfidence,
  InferenceSource,
  InferredColumnRule,
} from './heuristics/types.ts';
export { normalizeIdentifierTokens } from './heuristics/utils.ts';

function findCompositeForeignKeyTarget(
  table: TableMeta,
  column: ColumnMeta,
): ForeignKeyMeta | undefined {
  for (const cfk of table.compositeForeignKeys ?? []) {
    const idx = cfk.columns.findIndex((c) => c === column.name || c === column.propertyName);
    if (idx >= 0) {
      const targetColumn = cfk.targetColumns[idx];
      if (targetColumn) {
        return { targetTable: cfk.targetTable, targetColumn };
      }
    }
  }
  return undefined;
}

function resolveArrayRule(
  { key }: HeuristicInput,
  element: ColumnDataType,
): InferredColumnRule | undefined {
  if (element.kind === 'enum') {
    return {
      confidence: 'high',
      source: 'enum',
      reason: `enum[] (${element.variants.join(' | ')})`,
      generate: ({ faker }) => [faker.helpers.arrayElement(element.variants)],
    };
  }

  if (element.kind === 'uuid') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'UUID array',
      generate: ({ faker }) => [faker.string.uuid()],
    };
  }

  if (element.kind === 'string') {
    if (matchesExactOrSuffix(key, ['tokens', 'keys', 'secrets'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'opaque token array',
        generate: ({ faker }) => [faker.string.alphanumeric(32)],
      };
    }
    if (matchesExactOrSuffix(key, ['urls', 'uris', 'links', 'images', 'photos'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'URL array',
        generate: ({ faker }) => [faker.internet.url()],
      };
    }
    if (matchesExactOrSuffix(key, ['grant_types'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'OAuth grant types',
        generate: () => ['authorization_code', 'refresh_token'],
      };
    }
    if (matchesExactOrSuffix(key, ['response_types'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'OAuth response types',
        generate: () => ['code'],
      };
    }
    if (matchesExactOrSuffix(key, ['emails'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'email array',
        generate: ({ faker }) => [faker.internet.email().toLowerCase()],
      };
    }
    if (matchesExactOrSuffix(key, ['ids'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'identifier array',
        generate: ({ faker }) => [faker.string.uuid()],
      };
    }
    if (
      matchesExactOrSuffix(key, [
        'tags',
        'labels',
        'keywords',
        'categories',
        'scopes',
        'permissions',
        'roles',
      ])
    ) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'tag / label array',
        generate: ({ faker }) => [faker.word.noun().toLowerCase(), faker.word.noun().toLowerCase()],
      };
    }
  }

  return undefined;
}

function resolveStringRule(
  input: HeuristicInput,
  maxLength?: number,
): InferredColumnRule | undefined {
  return (
    resolveStringTemporalHeuristic(input, maxLength) ??
    resolveIdentityHeuristic(input, maxLength) ??
    resolveWebHeuristic(input, maxLength) ??
    resolveLocationHeuristic(input, maxLength) ??
    resolveContentHeuristic(input, maxLength)
  );
}

/**
 * The column's own default, as a new row in the app would get. Left out: '' and 0, which mean "not
 * filled in yet", and columns of a unique key, where rows have to differ.
 */
function resolveDefaultRule(
  table: TableMeta,
  column: ColumnMeta,
  input: HeuristicInput,
): InferredColumnRule | undefined {
  const { defaultValue, dataType } = column;
  if (defaultValue === undefined || defaultValue === '' || column.unique) return undefined;
  const isInKey = [table.compositePrimaryKey ?? [], ...(table.compositeUniqueKeys ?? [])].some(
    (key) => key.includes(column.name) || key.includes(column.propertyName),
  );
  if (isInKey) return undefined;

  if (dataType.kind === 'enum') {
    if (!dataType.variants.includes(String(defaultValue))) return undefined;
  } else if (dataType.kind === 'integer' || dataType.kind === 'decimal') {
    if (typeof defaultValue !== 'boolean' && !Number(defaultValue)) return undefined;
  } else if (dataType.kind === 'string') {
    // Text dates default to things like 'CURRENT_TIMESTAMP', which is no date in the row itself
    if (resolveStringTemporalHeuristic(input, dataType.maxLength)) return undefined;
  } else if (dataType.kind !== 'boolean') {
    return undefined;
  }

  return {
    confidence: 'high',
    source: 'heuristic',
    reason: `column default (${JSON.stringify(defaultValue)})`,
    generate: () => defaultValue,
  };
}

/**
 * Resolves the built-in heuristic or SQL type fallback rule for a column.
 * Shared by both runtime datagen and static `inspectSchema` so they never drift.
 */
export function resolveBuiltinRule(table: TableMeta, column: ColumnMeta): InferredColumnRule {
  if (column.foreignKey) {
    return {
      confidence: 'high',
      source: 'foreign_key',
      reason: `FK -> ${column.foreignKey.targetTable}.${column.foreignKey.targetColumn}`,
      generate: (ctx) => (column.nullable ? null : generateSqlFallback(column.dataType, ctx)),
    };
  }

  const compositeFk = findCompositeForeignKeyTarget(table, column);
  if (compositeFk) {
    return {
      confidence: 'high',
      source: 'foreign_key',
      reason: `composite FK -> ${compositeFk.targetTable}.${compositeFk.targetColumn}`,
      generate: (ctx) => (column.nullable ? null : generateSqlFallback(column.dataType, ctx)),
    };
  }

  if (column.autoIncrement) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'DB auto-increment column',
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  const key = normalizedColumnKey(column);
  const input: HeuristicInput = {
    table,
    column,
    key,
    tokens: normalizeIdentifierTokens(key),
  };

  const defaultRule = resolveDefaultRule(table, column, input);
  if (defaultRule) return defaultRule;

  if (column.dataType.kind === 'enum') {
    return {
      confidence: 'high',
      source: 'enum',
      reason: `enum(${column.dataType.variants.join(' | ')})`,
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  const isInCompositePk =
    table.compositePrimaryKey?.includes(column.name) ||
    table.compositePrimaryKey?.includes(column.propertyName);

  if (
    (column.primaryKey || (isInCompositePk && normalizedColumnKey(column) === 'id')) &&
    (column.dataType.kind === 'uuid' || column.dataType.kind === 'string')
  ) {
    const maxLength = column.dataType.kind === 'string' ? column.dataType.maxLength : undefined;
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'primary key deterministic UUID',
      generate: ({ faker }) => clampString(faker.string.uuid(), maxLength),
    };
  }

  if (
    column.dataType.kind === 'integer' &&
    column.dataType.min !== undefined &&
    column.dataType.min === column.dataType.max
  ) {
    const fixedVal = column.dataType.min;
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `SQL check constant (= ${fixedVal})`,
      generate: () => fixedVal,
    };
  }

  if (column.dataType.kind === 'uuid') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'UUID column',
      generate: ({ faker }) => faker.string.uuid(),
    };
  }

  if (column.dataType.kind === 'datetime' || column.dataType.kind === 'date') {
    const temporalRule = resolveTemporalHeuristic(input, column.dataType.kind);
    if (temporalRule) return temporalRule;
  }

  if (column.dataType.kind === 'time') {
    const timeRule = resolveTemporalHeuristic(input, 'iso_time');
    if (timeRule) return timeRule;
  }

  if (column.dataType.kind === 'string') {
    const stringRule = resolveStringRule(input, column.dataType.maxLength);
    if (stringRule) return stringRule;
  }

  if (column.dataType.kind === 'integer') {
    const intBoolRule = resolveBooleanHeuristic(input, 'integer');
    if (intBoolRule) return intBoolRule;
  }

  if (column.dataType.kind === 'integer' || column.dataType.kind === 'decimal') {
    const numericRule = resolveNumericHeuristic(input, column.dataType);
    if (numericRule) return numericRule;
  }

  if (column.dataType.kind === 'boolean') {
    const booleanRule = resolveBooleanHeuristic(input, 'boolean');
    if (booleanRule) return booleanRule;
  }

  if (column.dataType.kind === 'vector') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `random unit vector (${column.dataType.dimensions} dimensions)`,
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  if (column.dataType.kind === 'array') {
    const { element } = column.dataType;
    const arrayRule = resolveArrayRule(input, element);
    if (arrayRule && element.kind === 'string' && element.maxLength !== undefined) {
      const { maxLength } = element;
      return {
        ...arrayRule,
        generate: (ctx) =>
          (arrayRule.generate(ctx) as string[]).map((item) => clampString(item, maxLength)),
      };
    }
    if (arrayRule) return arrayRule;
    if (element.kind === 'string') {
      const itemRule = resolveCommonHeuristic({
        ...input,
        key: singularize(key),
        column: { ...column, dataType: element },
      });
      if (itemRule) return { ...itemRule, generate: (ctx) => [itemRule.generate(ctx)] };
    }
  }

  if (column.dataType.kind === 'json' && column.dataType.shape === 'array') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'JSON array',
      generate: () => [],
    };
  }

  if (
    column.dataType.kind === 'binary' &&
    matchesExactOrSuffix(key, [
      'password_hash',
      'passwordhash',
      'salt',
      'public_key',
      'private_key',
      'secret',
      'key',
      'hash',
    ])
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'binary cryptographic bytes',
      generate: ({ faker }) => {
        const bytes = new Uint8Array(32);
        for (let i = 0; i < bytes.length; i++) {
          bytes[i] = faker.number.int({ min: 0, max: 255 });
        }
        return bytes;
      },
    };
  }

  if (
    column.dataType.kind === 'string' &&
    typeof column.defaultValue === 'string' &&
    !column.unique
  ) {
    const literalDefault = column.defaultValue;
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `SQL default (${JSON.stringify(literalDefault)})`,
      generate: () => literalDefault,
    };
  }

  if (column.dataType.kind === 'unknown' && column.nullable) {
    return {
      confidence: 'low',
      source: 'sql_fallback',
      reason: `${column.dataType.nativeType} is not a type Thulir can generate`,
      generate: () => null,
    };
  }

  const commonRule = resolveCommonHeuristic(input);
  if (commonRule) return commonRule;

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
