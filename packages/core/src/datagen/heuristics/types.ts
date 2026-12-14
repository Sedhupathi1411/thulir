import type { Faker } from '@faker-js/faker';
import type { ColumnMeta, TableMeta } from '../../schema/types.ts';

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

export interface HeuristicInput {
  readonly table: TableMeta;
  readonly column: ColumnMeta;
  readonly key: string;
  readonly tokens: readonly string[];
}
