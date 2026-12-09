import type { Faker } from '@faker-js/faker';
import type { ColumnMeta, TableMeta } from '../schema/types.ts';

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

/**
 * Resolves the built-in heuristic or SQL type fallback rule for a column.
 * Shared by both runtime datagen and static `inspectSchema` so they never drift.
 */
export function resolveBuiltinRule(_table: TableMeta, _column: ColumnMeta): InferredColumnRule {
  throw new Error('Not implemented: resolveBuiltinRule');
}

export function inferColumnValue(
  _table: TableMeta,
  _column: ColumnMeta,
  _ctx: InferContext,
): unknown {
  throw new Error('Not implemented: inferColumnValue');
}
