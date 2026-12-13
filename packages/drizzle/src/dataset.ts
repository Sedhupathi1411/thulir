import {
  type Dataset,
  type DatasetConstraints,
  type DatasetFieldPattern,
  type DatasetFields,
  type DatasetLoader,
  type DatasetOptions,
  type DatasetPicker,
  defineDataset as defineCoreDataset,
  type MatcherPredicate,
  type SeedValue,
} from '@thulir/core';
import type { AnyColumn, Column, GetColumnData } from 'drizzle-orm';
import { getDrizzleTableName } from './extract/index.ts';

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

function columnToPredicate(col: AnyColumn): MatcherPredicate {
  const boundTableName = getDrizzleTableName(col.table);
  const boundSqlName = col.name;
  return (column, table) => table.name === boundTableName && column.name === boundSqlName;
}

function buildCoreFields<TColumns extends DrizzleDatasetColumnsMap>(
  columns: TColumns,
): DatasetFields<InferDatasetRecord<TColumns>> {
  const fields: Record<string, DatasetFieldPattern> = {};
  for (const [fieldKey, target] of Object.entries(columns)) {
    if (Array.isArray(target)) {
      fields[fieldKey] = (target as readonly AnyColumn[]).map(columnToPredicate);
    } else {
      fields[fieldKey] = columnToPredicate(target as AnyColumn);
    }
  }
  return fields as DatasetFields<InferDatasetRecord<TColumns>>;
}

/**
 * Defines a Drizzle-typed correlated dataset bound directly to schema columns.
 * Record shapes and override constraints are inferred from the Drizzle columns with zero magic strings.
 */
export function defineDataset<const TColumns extends DrizzleDatasetColumnsMap>(
  options: DrizzleDatasetOptions<TColumns>,
): DrizzleDataset<TColumns> {
  const fields = buildCoreFields(options.columns);

  const coreOptions = (
    'records' in options && options.records !== undefined
      ? {
          name: options.name,
          fields,
          ...(options.seed !== undefined ? { seed: options.seed } : {}),
          records: options.records,
        }
      : {
          name: options.name,
          fields,
          ...(options.seed !== undefined ? { seed: options.seed } : {}),
          pick: options.pick,
        }
  ) as DatasetOptions<InferDatasetRecord<TColumns>>;

  const coreDataset = defineCoreDataset(coreOptions);

  return {
    ...coreDataset,
    columns: options.columns,
  };
}
