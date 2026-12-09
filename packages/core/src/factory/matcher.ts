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

export function matchColumn(
  _table: TableMeta,
  _column: ColumnMeta,
  _matchers: readonly ColumnMatcher[],
): ColumnMatcher | undefined {
  throw new Error('Not implemented: matchColumn');
}
