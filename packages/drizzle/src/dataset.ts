import type {
  Dataset,
  DatasetConstraints,
  DatasetLoader,
  DatasetPicker,
  SeedValue,
} from '@thulir/core';
import type { AnyColumn, Column, GetColumnData } from 'drizzle-orm';

export type DrizzleDatasetColumnTarget = AnyColumn | readonly [AnyColumn, ...AnyColumn[]];

export type DrizzleDatasetColumnsMap = Readonly<Record<string, DrizzleDatasetColumnTarget>>;

type ColumnTargetValue<TTarget extends DrizzleDatasetColumnTarget> = TTarget extends Column
  ? GetColumnData<TTarget, 'query'>
  : TTarget extends readonly (infer TCol extends Column)[]
    ? GetColumnData<TCol, 'query'>
    : never;

export type InferDatasetRecord<TColumns extends DrizzleDatasetColumnsMap> = {
  readonly [K in keyof TColumns]: ColumnTargetValue<TColumns[K]>;
};

export interface DrizzleBaseDatasetOptions<TColumns extends DrizzleDatasetColumnsMap> {
  readonly name: string;
  /** Maps each record field to one or more real Drizzle schema columns (zero magic strings). */
  readonly columns: TColumns;
  readonly seed?: SeedValue;
}

export interface DrizzleArrayDatasetOptions<TColumns extends DrizzleDatasetColumnsMap>
  extends DrizzleBaseDatasetOptions<TColumns> {
  /** User-supplied real records (static array, imported JSON, or sync/async loader function). */
  readonly records:
    | readonly InferDatasetRecord<TColumns>[]
    | DatasetLoader<InferDatasetRecord<TColumns>>;
  readonly pick?: never;
}

export interface DrizzlePickerDatasetOptions<TColumns extends DrizzleDatasetColumnsMap>
  extends DrizzleBaseDatasetOptions<TColumns> {
  /** Custom sync/async picker (e.g. wrapping `country-state-city` or another dataset library). */
  readonly pick: DatasetPicker<InferDatasetRecord<TColumns>>;
  readonly records?: never;
}

export type DrizzleDatasetOptions<TColumns extends DrizzleDatasetColumnsMap> =
  | DrizzleArrayDatasetOptions<TColumns>
  | DrizzlePickerDatasetOptions<TColumns>;

export type DrizzleDatasetConstraints<TColumns extends DrizzleDatasetColumnsMap> =
  DatasetConstraints<InferDatasetRecord<TColumns>>;

export interface DrizzleDataset<
  TColumns extends DrizzleDatasetColumnsMap = DrizzleDatasetColumnsMap,
> extends Dataset<InferDatasetRecord<TColumns>> {
  readonly columns: TColumns;
}

/**
 * Defines a Drizzle-typed correlated dataset bound directly to schema columns.
 * Record shapes and override constraints are inferred from the Drizzle columns with zero magic strings.
 */
export function defineDataset<const TColumns extends DrizzleDatasetColumnsMap>(
  _options: DrizzleDatasetOptions<TColumns>,
): DrizzleDataset<TColumns> {
  throw new Error('Not implemented: defineDataset');
}
