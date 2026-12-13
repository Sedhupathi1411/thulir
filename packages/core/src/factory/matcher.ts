import type { ColumnMeta, TableMeta } from '../schema/types.ts';
import type { SeedValue } from '../seed/hash.ts';
import type { ColumnGeneratorContext } from './types.ts';

export type MatcherPredicate = (column: ColumnMeta, table: TableMeta) => boolean;

export type MatcherPattern = string | RegExp | MatcherPredicate;

export interface MatcherGeneratorContext extends ColumnGeneratorContext<Record<string, unknown>> {
  readonly table: TableMeta;
  readonly column: ColumnMeta;
}

export type MatcherGeneratorFn = (ctx: MatcherGeneratorContext) => unknown | Promise<unknown>;

export interface ColumnMatcher {
  readonly match: MatcherPattern;
  readonly generate: MatcherGeneratorFn;
  readonly seed?: SeedValue;
  readonly name?: string;
}

export function matchesPattern(
  table: TableMeta,
  column: ColumnMeta,
  pattern: MatcherPattern,
): boolean {
  if (typeof pattern === 'string') {
    return column.propertyName === pattern || column.name === pattern;
  }

  if (pattern instanceof RegExp) {
    const resetStateful = pattern.global || pattern.sticky;
    if (resetStateful) pattern.lastIndex = 0;
    if (pattern.test(column.propertyName)) {
      if (resetStateful) pattern.lastIndex = 0;
      return true;
    }
    if (resetStateful) pattern.lastIndex = 0;
    const matched = pattern.test(column.name);
    if (resetStateful) pattern.lastIndex = 0;
    return matched;
  }

  return Boolean(pattern(column, table));
}

export function matchColumn(
  table: TableMeta,
  column: ColumnMeta,
  matchers: readonly ColumnMatcher[],
): ColumnMatcher | undefined {
  for (const matcher of matchers) {
    if (matchesPattern(table, column, matcher.match)) {
      return matcher;
    }
  }
  return undefined;
}
