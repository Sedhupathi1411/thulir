import { resolveGraphValues, type TableRefResolver } from '../datagen/graph-resolver.ts';
import { createUniqueTracker } from '../datagen/unique.ts';
import type { AnyDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import type { FactoryRegistry } from '../factory/types.ts';
import { expandPlan, type PlanGraph, synthesizeAutoParents, validatePlan } from '../graph/plan.ts';
import {
  ROW_REF_SYMBOL,
  ROWS_REF_SYMBOL,
  type RowRef,
  type RowsRef,
  type SeedMode,
} from '../graph/types.ts';
import { topologicalSort } from '../schema/topo.ts';
import type { SchemaMeta, TableMeta } from '../schema/types.ts';
import type { ReferenceDateInput } from '../seed/prng.ts';
import type { OrmAdapter, UpdateRowPatch } from './adapter.ts';

export interface PushOptions {
  readonly mode?: SeedMode;
  readonly dryRun?: boolean;
  readonly showSamples?: boolean;
}

export interface ExecutePlanOptions extends PushOptions {
  readonly matchers?: readonly ColumnMatcher[];
  readonly datasets?: readonly AnyDataset[];
  readonly referenceDate?: ReferenceDateInput;
  readonly tableRefResolver?: TableRefResolver;
}

export interface TableSeedSummary {
  readonly tableName: string;
  readonly inserted: number;
  readonly upserted: number;
  readonly skipped: number;
  readonly samples?: readonly Record<string, unknown>[];
}

export interface SeedSummary {
  readonly rootSeed: string | number;
  readonly tables: readonly TableSeedSummary[];
  readonly totalRows: number;
}

export interface SeedResult {
  get<TRow>(ref: RowRef<TRow>): TRow;
  get<TRow>(ref: RowsRef<TRow>): readonly TRow[];
  readonly summary: SeedSummary;
}

function resolveTargetColumnKey(
  schema: SchemaMeta,
  table: TableMeta,
  fkColumnProp: string,
  targetTableName: string,
): string {
  const fkCol = table.columns.find(
    (c) => c.propertyName === fkColumnProp || c.name === fkColumnProp,
  );
  const targetSqlCol = fkCol?.foreignKey?.targetColumn;
  const targetTable = schema.tables.get(targetTableName);
  if (targetTable && targetSqlCol) {
    const match = targetTable.columns.find(
      (c) => c.name === targetSqlCol || c.propertyName === targetSqlCol,
    );
    if (match) return match.propertyName;
  }
  const pkCol = targetTable?.columns.find((c) => c.primaryKey);
  return pkCol?.propertyName ?? 'id';
}

export async function executePlan(
  graph: PlanGraph,
  schema: SchemaMeta,
  factories: FactoryRegistry,
  adapter: OrmAdapter,
  options?: ExecutePlanOptions,
): Promise<SeedResult> {
  const issues = validatePlan(graph, schema);
  const errors = issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new Error(
      `Invalid seed plan:\n${errors.map((e) => `- [${e.code}] ${e.message}`).join('\n')}`,
    );
  }

  const normalizedGraph = synthesizeAutoParents(graph, schema, factories);
  const expanded = expandPlan(normalizedGraph, schema, factories);

  const uniqueTracker = createUniqueTracker();
  const resolved = await resolveGraphValues({
    schema,
    plan: expanded,
    rootSeed: normalizedGraph.rootSeed,
    referenceDate: options?.referenceDate,
    factories,
    matchers: options?.matchers,
    datasets: options?.datasets,
    uniqueTracker,
    tableRefResolver: options?.tableRefResolver,
  });

  const materializedByRowId = new Map<string, Record<string, unknown>>();
  const tableSummaries: TableSeedSummary[] = [];

  if (options?.dryRun) {
    for (const batch of expanded.batches) {
      const table = schema.tables.get(batch.tableName);
      let inserted = 0;
      let upserted = 0;
      const samples: Record<string, unknown>[] = [];

      for (const rowSpec of batch.rows) {
        const row = { ...(resolved.valuesByRowId.get(rowSpec.rowId) ?? {}) };
        if (table) {
          for (const edge of rowSpec.edges) {
            const parentRow = materializedByRowId.get(edge.targetRowId);
            if (!parentRow) continue;
            const targetKey = resolveTargetColumnKey(
              schema,
              table,
              edge.fkColumn,
              edge.targetTable,
            );
            if (targetKey in parentRow) {
              row[edge.fkColumn] = parentRow[targetKey];
            }
          }
        }
        materializedByRowId.set(rowSpec.rowId, row);
        if (rowSpec.kind === 'upsert' || rowSpec.kind === 'upsertMany') {
          upserted++;
        } else {
          inserted++;
        }
        if (options.showSamples && samples.length < 3) {
          samples.push(row);
        }
      }

      tableSummaries.push({
        tableName: batch.tableName,
        inserted,
        upserted,
        skipped: 0,
        ...(options.showSamples ? { samples } : {}),
      });
    }
  } else {
    await adapter.runAtomic(async (txAdapter) => {
      if (options?.mode === 'reset') {
        const { order } = topologicalSort(schema);
        await txAdapter.resetTables([...order].reverse());
      }

      for (const batch of expanded.batches) {
        const table = schema.tables.get(batch.tableName);
        if (!table) continue;

        // Bind FK values from already-materialized parent rows (supports both UUID and serial PKs)
        const preparedRows: {
          spec: (typeof batch.rows)[number];
          values: Record<string, unknown>;
        }[] = [];

        for (const rowSpec of batch.rows) {
          const values: Record<string, unknown> = {
            ...(resolved.valuesByRowId.get(rowSpec.rowId) ?? {}),
          };

          for (const edge of rowSpec.edges) {
            const parentRow = materializedByRowId.get(edge.targetRowId);
            if (!parentRow) {
              throw new Error(
                `Parent row "${edge.targetRowId}" (${edge.targetTable}) was not materialized before "${batch.tableName}"`,
              );
            }
            const targetKey = resolveTargetColumnKey(
              schema,
              table,
              edge.fkColumn,
              edge.targetTable,
            );
            values[edge.fkColumn] = parentRow[targetKey];
          }

          preparedRows.push({ spec: rowSpec, values });
        }

        let inserted = 0;
        let upserted = 0;
        const samples: Record<string, unknown>[] = [];

        // Partition into upsert groups (keyed by targetColumns) vs insert rows
        const upsertGroups = new Map<
          string,
          { targetColumns: readonly string[]; items: typeof preparedRows }
        >();
        const insertItems: typeof preparedRows = [];

        for (const item of preparedRows) {
          if (
            (item.spec.kind === 'upsert' || item.spec.kind === 'upsertMany') &&
            item.spec.upsertTargetColumns &&
            item.spec.upsertTargetColumns.length > 0
          ) {
            const key = item.spec.upsertTargetColumns.join(',');
            let group = upsertGroups.get(key);
            if (!group) {
              group = { targetColumns: item.spec.upsertTargetColumns, items: [] };
              upsertGroups.set(key, group);
            }
            group.items.push(item);
          } else {
            insertItems.push(item);
          }
        }

        for (const group of upsertGroups.values()) {
          const returned = await txAdapter.upsertBatch({
            tableName: batch.tableName,
            rows: group.items.map((i) => i.values),
            targetColumns: group.targetColumns,
          });
          for (let idx = 0; idx < group.items.length; idx++) {
            const item = group.items[idx];
            if (!item) continue;
            const materialized = returned[idx] ?? item.values;
            materializedByRowId.set(item.spec.rowId, materialized);
            upserted++;
            if (options?.showSamples && samples.length < 3) {
              samples.push(materialized);
            }
          }
        }

        if (insertItems.length > 0) {
          const returned = await txAdapter.insertBatch({
            tableName: batch.tableName,
            rows: insertItems.map((i) => i.values),
            skipExisting: options?.mode === 'skipExisting',
          });
          for (let idx = 0; idx < insertItems.length; idx++) {
            const item = insertItems[idx];
            if (!item) continue;
            const materialized = returned[idx] ?? item.values;
            materializedByRowId.set(item.spec.rowId, materialized);
            inserted++;
            if (options?.showSamples && samples.length < 3) {
              samples.push(materialized);
            }
          }
        }

        tableSummaries.push({
          tableName: batch.tableName,
          inserted,
          upserted,
          skipped: 0,
          ...(options?.showSamples ? { samples } : {}),
        });
      }

      if (resolved.deferredUpdates.length > 0 && resolved.resolveDeferred) {
        const patchesByRowId = await resolved.resolveDeferred(materializedByRowId);
        const updatesByTable = new Map<string, UpdateRowPatch[]>();

        for (const [rowId, patchValues] of patchesByRowId) {
          const spec = expanded.rowsById.get(rowId);
          const materialized = materializedByRowId.get(rowId);
          if (!spec || !materialized) continue;
          const table = schema.tables.get(spec.tableName);
          if (!table) continue;

          const pkColumns = table.columns.filter((c) => c.primaryKey);
          const where: Record<string, unknown> = {};
          for (const pkCol of pkColumns) {
            where[pkCol.propertyName] =
              pkCol.propertyName in materialized
                ? materialized[pkCol.propertyName]
                : materialized[pkCol.name];
          }
          if (Object.keys(where).length === 0) continue;

          let list = updatesByTable.get(table.name);
          if (!list) {
            list = [];
            updatesByTable.set(table.name, list);
          }
          list.push({ where, values: patchValues });

          // Mutate in-place so SeedResult.get() and summary samples reflect final values
          Object.assign(materialized, patchValues);
        }

        for (const [tableName, updates] of updatesByTable) {
          await txAdapter.updateBatch({ tableName, updates });
        }
      }
    });
  }

  const totalRows = tableSummaries.reduce((sum, t) => sum + t.inserted + t.upserted, 0);
  const summary: SeedSummary = {
    rootSeed: normalizedGraph.rootSeed,
    tables: tableSummaries,
    totalRows,
  };

  function get<TRow>(ref: RowRef<TRow>): TRow;
  function get<TRow>(ref: RowsRef<TRow>): readonly TRow[];
  function get<TRow>(ref: RowRef<TRow> | RowsRef<TRow>): TRow | readonly TRow[] {
    const rowIds = expanded.rowIdsByRefId.get(ref.id);
    if (!rowIds) {
      throw new Error(`Unknown plan handle "${ref.id}" (table "${ref.tableName}")`);
    }

    if (ROW_REF_SYMBOL in ref) {
      const rowId = rowIds[0];
      const row = rowId ? materializedByRowId.get(rowId) : undefined;
      if (!row) {
        throw new Error(
          `Row for handle "${ref.id}" (table "${ref.tableName}") was not materialized`,
        );
      }
      return row as TRow;
    }

    if (ROWS_REF_SYMBOL in ref) {
      return rowIds.map((rowId) => {
        const row = materializedByRowId.get(rowId);
        if (!row) {
          throw new Error(`Row "${rowId}" for handle "${ref.id}" was not materialized`);
        }
        return row as TRow;
      });
    }

    throw new Error('Invalid handle passed to SeedResult.get()');
  }

  return { get, summary };
}
