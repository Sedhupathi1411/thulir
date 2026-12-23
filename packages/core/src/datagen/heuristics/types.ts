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
  /** Set when the rule picks from a fixed list of words. */
  readonly choices?: readonly string[];
  /** Set on dates that mark when the row came to exist: moves one to `date` or later. */
  readonly moveAfter?: (value: unknown, date: Date, now: Date) => unknown;
}

export interface HeuristicInput {
  readonly table: TableMeta;
  readonly column: ColumnMeta;
  readonly key: string;
  readonly tokens: readonly string[];
}
