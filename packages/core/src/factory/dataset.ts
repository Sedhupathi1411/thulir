import type { ColumnMeta, TableMeta } from '../schema/types.ts';
import type { SeedValue } from '../seed/hash.ts';
import type { Prng } from '../seed/prng.ts';
import { type MatcherPattern, matchesPattern } from './matcher.ts';

export type DatasetFieldPattern = MatcherPattern | readonly MatcherPattern[];

export type DatasetFields<TRecord extends object> = {
  readonly [K in keyof TRecord]?: DatasetFieldPattern;
};

export type DatasetConstraints<TRecord extends object> = {
  readonly [K in keyof TRecord]?: TRecord[K];
};

export type DatasetPicker<TRecord extends object> = (
  constraints: DatasetConstraints<TRecord>,
  prng: Prng,
) => TRecord | Promise<TRecord>;

export type DatasetLoader<TRecord extends object> = () =>
  | readonly TRecord[]
  | Promise<readonly TRecord[]>;

export interface BaseDatasetOptions<TRecord extends object> {
  readonly name: string;
  readonly fields: DatasetFields<TRecord>;
  readonly seed?: SeedValue;
}

export interface ArrayDatasetOptions<TRecord extends object> extends BaseDatasetOptions<TRecord> {
  /** User-supplied real or curated records (array or sync/async loader function). */
  readonly records: readonly TRecord[] | DatasetLoader<TRecord>;
  readonly pick?: never;
}

export interface PickerDatasetOptions<TRecord extends object> extends BaseDatasetOptions<TRecord> {
  /** Custom lookup/adapter (e.g. wrapping `country-state-city` without loading everything in RAM). */
  readonly pick: DatasetPicker<TRecord>;
  readonly records?: never;
}

export type DatasetOptions<TRecord extends object> =
  | ArrayDatasetOptions<TRecord>
  | PickerDatasetOptions<TRecord>;

export interface Dataset<TRecord extends object = Record<string, unknown>> {
  readonly name: string;
  readonly fields: DatasetFields<TRecord>;
  readonly seed?: SeedValue;
  readonly records?: readonly TRecord[] | DatasetLoader<TRecord>;
  readonly pick?: DatasetPicker<TRecord>;
}

// biome-ignore lint/suspicious/noExplicitAny: allows heterogeneous typed Dataset<T> instances in one array
export type AnyDataset = Dataset<any>;

export interface DatasetMatch {
  readonly dataset: AnyDataset;
  readonly fieldKey: string;
}

/**
 * Defines a user-supplied correlated dataset so sibling columns on a row
 * (e.g. `countryCode`, `city`, `timezone`, `currency`) resolve from the same
 * real record deterministically and respect explicit overrides as constraints.
 */
export function defineDataset<TRecord extends object>(
  options: DatasetOptions<TRecord>,
): Dataset<TRecord> {
  if (!options.name || options.name.trim().length === 0) {
    throw new Error('defineDataset requires a non-empty "name"');
  }

  const fieldEntries = Object.entries(options.fields);
  if (fieldEntries.length === 0) {
    throw new Error(`Dataset "${options.name}" must map at least one field`);
  }

  const hasRecords = 'records' in options && options.records !== undefined;
  const hasPick = 'pick' in options && options.pick !== undefined;

  if (hasRecords === hasPick) {
    throw new Error(
      `Dataset "${options.name}" must provide either "records" or "pick" (but not both)`,
    );
  }

  if (hasRecords && Array.isArray(options.records) && options.records.length === 0) {
    throw new Error(`Dataset "${options.name}" cannot have an empty "records" array`);
  }

  return {
    name: options.name,
    fields: options.fields,
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(hasRecords ? { records: options.records } : {}),
    ...(hasPick ? { pick: options.pick } : {}),
  };
}

export function matchesDatasetFieldPattern(
  table: TableMeta,
  column: ColumnMeta,
  pattern: DatasetFieldPattern,
): boolean {
  if (Array.isArray(pattern)) {
    return (pattern as readonly MatcherPattern[]).some((p) => matchesPattern(table, column, p));
  }
  return matchesPattern(table, column, pattern as MatcherPattern);
}

export function matchDataset(
  table: TableMeta,
  column: ColumnMeta,
  datasets: readonly AnyDataset[],
): DatasetMatch | undefined {
  for (const dataset of datasets) {
    for (const [fieldKey, pattern] of Object.entries(dataset.fields)) {
      if (pattern === undefined) continue;
      if (matchesDatasetFieldPattern(table, column, pattern as DatasetFieldPattern)) {
        return { dataset, fieldKey };
      }
    }
  }
  return undefined;
}
