import { resolveGraphValues, type TableRefResolver } from '../datagen/graph-resolver.ts';
import { createUniqueTracker } from '../datagen/unique.ts';
import type { AnyDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import type { FactoryRegistry } from '../factory/types.ts';
import {
  AUTO_PARENT_PREFIX,
  expandPlan,
  type PlanGraph,
  synthesizeAutoParents,
  validatePlan,
} from '../graph/plan.ts';
import {
  type ExpandedPlan,
  type ExpandedRowSpec,
  InvalidPlanError,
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
import { checkRows } from './check-rows.ts';

export interface PushOptions {
  readonly mode?: SeedMode;
  readonly dryRun?: boolean;
  readonly showSamples?: boolean;
  /**
   * The database `reset` is meant to clear, e.g. `ep-staging.neon.tech/app`. Required for remote
   * databases not listed in `targets.resettable`; the reset is refused if it does not match.
   */
  readonly target?: string;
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
  /**
   * Set by `skipExisting` when nothing identifies this table's rows (no unique column and no
   * `matchBy`), so running again inserts them again.
   */
  readonly duplicatesOnRerun?: true;
  readonly samples?: readonly Record<string, unknown>[];
}

/** Parent rows the plan did not ask for, which Thulir added because other rows cannot exist without. */
export interface AutoCreatedParents {
  readonly tableName: string;
  readonly rows: number;
  /** Rows of the plan that link to them, by table. */
  readonly usedBy: readonly { readonly tableName: string; readonly rows: number }[];
}

export interface SeedSummary {
  readonly rootSeed: string | number;
  readonly tables: readonly TableSeedSummary[];
  readonly totalRows: number;
  readonly autoCreated?: readonly AutoCreatedParents[];
}

export interface SeedResult {
  get<TRow>(ref: RowRef<TRow>): TRow;
  get<TRow>(ref: RowsRef<TRow>): readonly TRow[];
  readonly summary: SeedSummary;
}

interface PreparedRowItem {
  readonly spec: ExpandedRowSpec;
  readonly values: Record<string, unknown>;
}

interface PendingDeferredFkEdge {
  readonly rowId: string;
  readonly tableName: string;
  readonly fkColumnProp: string;
  readonly targetRowId: string;
  readonly targetTable: string;
  readonly targetColumn?: string;
}

interface PendingDeferredFkValue {
  readonly rowId: string;
  readonly tableName: string;
  readonly columnProp: string;
  readonly value: unknown;
}

function resolveTargetColumnKey(
  schema: SchemaMeta,
  table: TableMeta,
  fkColumnProp: string,
  targetTableName: string,
  explicitTargetCol?: string,
): string {
  const fkCol = table.columns.find(
    (c) => c.propertyName === fkColumnProp || c.name === fkColumnProp,
  );
  let targetSqlCol = explicitTargetCol ?? fkCol?.foreignKey?.targetColumn;
  if (!targetSqlCol && fkCol) {
    for (const cfk of table.compositeForeignKeys ?? []) {
      if (cfk.targetTable !== targetTableName) continue;
      const idx = cfk.columns.findIndex((c) => c === fkCol.name || c === fkCol.propertyName);
      if (idx >= 0 && cfk.targetColumns[idx]) {
        targetSqlCol = cfk.targetColumns[idx];
        break;
      }
    }
  }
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

function serializeKeyPart(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value instanceof Date) return `date:${value.toISOString()}`;
  return `${typeof value}:${String(value)}`;
}

function normalizeColumnPropNames(table: TableMeta, cols: readonly string[]): readonly string[] {
  return cols.map((name) => {
    const found = table.columns.find((c) => c.propertyName === name || c.name === name);
    return found?.propertyName ?? name;
  });
}

function readRowValue(
  table: TableMeta,
  row: Readonly<Record<string, unknown>>,
  propName: string,
): unknown {
  if (propName in row) return row[propName];
  const col = table.columns.find((c) => c.propertyName === propName || c.name === propName);
  if (col && col.name in row) return row[col.name];
  return undefined;
}

function buildRowKeySignature(
  table: TableMeta,
  row: Readonly<Record<string, unknown>>,
  matchProps: readonly string[],
): string | undefined {
  const parts: string[] = [];
  for (const prop of matchProps) {
    const val = readRowValue(table, row, prop);
    if (val === undefined || val === null) {
      return undefined;
    }
    parts.push(`${prop}=${serializeKeyPart(val)}`);
  }
  return parts.length > 0 ? parts.join('|') : undefined;
}

/** Whether the database itself rejects a second copy of a generated row. */
function hasUniqueKey(table: TableMeta): boolean {
  return (
    (table.compositePrimaryKey?.length ?? 0) > 0 ||
    (table.compositeUniqueKeys?.length ?? 0) > 0 ||
    table.columns.some((c) => (c.unique || c.primaryKey) && !c.autoIncrement)
  );
}

/** Whether the database rejects two rows with the same values in exactly these columns. */
function isUniqueKey(table: TableMeta, props: readonly string[]): boolean {
  const wanted = [...props].sort().join();
  const keys = [
    ...table.columns.filter((c) => c.unique || c.primaryKey).map((c) => [c.propertyName]),
    ...(table.compositeUniqueKeys ?? []),
    ...(table.compositePrimaryKey ? [table.compositePrimaryKey] : []),
  ];
  return keys.some((key) => [...normalizeColumnPropNames(table, key)].sort().join() === wanted);
}

function collectCandidateMatchColumnSets(
  table: TableMeta,
  items: readonly PreparedRowItem[],
): readonly (readonly string[])[] {
  const seen = new Set<string>();
  const sets: (readonly string[])[] = [];

  const pushSet = (rawCols: readonly string[]): void => {
    if (rawCols.length === 0) return;
    const normalized = normalizeColumnPropNames(table, rawCols);
    const sig = normalized.join(',');
    if (seen.has(sig)) return;
    seen.add(sig);
    sets.push(normalized);
  };

  // 1. Explicit factory.matchBy natural keys (highest priority for staging hydration)
  for (const item of items) {
    if (item.spec.factory?.matchBy && item.spec.factory.matchBy.length > 0) {
      pushSet(item.spec.factory.matchBy);
    }
  }

  // 2. Single-column UNIQUE constraints (e.g. email, slug, handle)
  for (const col of table.columns) {
    if (col.unique && !col.primaryKey) {
      pushSet([col.propertyName]);
    }
  }

  // 3. Composite UNIQUE constraints
  for (const constraint of table.compositeUniqueKeys ?? []) {
    pushSet(constraint);
  }

  // 4. Primary key column(s) (deterministic UUIDs or composite join PKs)
  const pkCols =
    table.compositePrimaryKey && table.compositePrimaryKey.length > 0
      ? table.compositePrimaryKey
      : table.columns.filter((c) => c.primaryKey).map((c) => c.propertyName);
  if (pkCols.length > 0) {
    pushSet(pkCols);
  }

  return sets;
}

function buildPkWhereClause(
  table: TableMeta,
  materialized: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const pkColumns =
    table.compositePrimaryKey && table.compositePrimaryKey.length > 0
      ? table.compositePrimaryKey
          .map((name) => table.columns.find((c) => c.name === name || c.propertyName === name))
          .filter((c): c is NonNullable<typeof c> => c !== undefined)
      : table.columns.filter((c) => c.primaryKey);
  const where: Record<string, unknown> = {};
  for (const pkCol of pkColumns) {
    where[pkCol.propertyName] =
      pkCol.propertyName in materialized
        ? materialized[pkCol.propertyName]
        : materialized[pkCol.name];
  }
  return where;
}

interface UpsertGroup {
  readonly targetColumns: readonly string[];
  readonly updateColumns: readonly string[];
  readonly items: PreparedRowItem[];
}

/** Columns the caller passed, minus the conflict target and primary key, which never change. */
function resolveUpsertUpdateColumns(
  table: TableMeta,
  spec: ExpandedRowSpec,
  targetColumns: readonly string[],
): readonly string[] {
  const fixed = new Set([
    ...targetColumns,
    ...normalizeColumnPropNames(table, table.compositePrimaryKey ?? []),
    ...table.columns.filter((c) => c.primaryKey).map((c) => c.propertyName),
  ]);
  const provided = spec.upsertProvidedColumns ?? Object.keys(spec.overrides);
  return normalizeColumnPropNames(table, provided).filter((name) => !fixed.has(name));
}

async function runUpsertGroup(
  adapter: OrmAdapter,
  table: TableMeta,
  group: UpsertGroup,
  onExisting: (item: PreparedRowItem) => void,
): Promise<readonly (readonly [PreparedRowItem, Record<string, unknown>])[]> {
  const { targetColumns, updateColumns, items } = group;
  const signatures = items.map((i) => buildRowKeySignature(table, i.values, targetColumns));

  const keys = items
    .filter((_, idx) => signatures[idx] !== undefined)
    .map(({ values }) =>
      Object.fromEntries(targetColumns.map((c) => [c, readRowValue(table, values, c)])),
    );
  const existingBySignature = new Map<string, Record<string, unknown>>();
  if (keys.length > 0) {
    const rows = await adapter.findExisting({
      tableName: table.name,
      matchColumns: targetColumns,
      keys,
    });
    for (const row of rows) {
      const signature = buildRowKeySignature(table, row, targetColumns);
      if (signature) existingBySignature.set(signature, { ...row });
    }
  }

  const results: [PreparedRowItem, Record<string, unknown>][] = [];
  const toWrite: PreparedRowItem[] = [];
  items.forEach((item, idx) => {
    const signature = signatures[idx];
    const existing = signature ? existingBySignature.get(signature) : undefined;
    if (existing) onExisting(item);
    if (existing && updateColumns.length === 0) {
      results.push([item, existing]);
    } else {
      toWrite.push(item);
    }
  });

  if (toWrite.length > 0) {
    const returned = await adapter.upsertBatch({
      tableName: table.name,
      rows: toWrite.map((i) => i.values),
      targetColumns,
      updateColumns,
    });
    if (returned.length !== toWrite.length) {
      throw new Error(
        `Upsert into "${table.name}" returned ${returned.length} of ${toWrite.length} rows, so child rows cannot be linked safely.`,
      );
    }
    toWrite.forEach((item, idx) => {
      results.push([item, returned[idx] ?? item.values]);
    });
  }
  return results;
}

function summarizeAutoParents(expanded: ExpandedPlan): readonly AutoCreatedParents[] {
  const isAuto = (row: ExpandedRowSpec | undefined): boolean =>
    row?.refId.startsWith(AUTO_PARENT_PREFIX) ?? false;
  const usedBy = new Map<string, Map<string, number>>();
  for (const row of expanded.rowsById.values()) {
    if (isAuto(row)) continue;
    const parents = row.edges.filter((e) => isAuto(expanded.rowsById.get(e.targetRowId)));
    for (const parent of new Set(parents.map((e) => e.targetTable))) {
      const counts = usedBy.get(parent) ?? new Map<string, number>();
      counts.set(row.tableName, (counts.get(row.tableName) ?? 0) + 1);
      usedBy.set(parent, counts);
    }
  }
  return expanded.batches.flatMap(({ tableName, rows }) => {
    const count = rows.filter(isAuto).length;
    if (count === 0) return [];
    const users = [...(usedBy.get(tableName) ?? [])].map(([name, n]) => ({
      tableName: name,
      rows: n,
    }));
    return [{ tableName, rows: count, usedBy: users }];
  });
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
  if (errors.length > 0) throw new InvalidPlanError(errors);

  const normalizedGraph = synthesizeAutoParents(graph, schema, factories, {
    matchers: options?.matchers,
    datasets: options?.datasets,
  });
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
  const skippedRowIds = new Set<string>();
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
            const parentRow =
              materializedByRowId.get(edge.targetRowId) ??
              resolved.valuesByRowId.get(edge.targetRowId);
            if (!parentRow) continue;
            const targetKey = resolveTargetColumnKey(
              schema,
              table,
              edge.fkColumn,
              edge.targetTable,
              edge.targetColumn,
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

    const rowIssues = checkRows({
      schema,
      expanded,
      valuesByRowId: resolved.valuesByRowId,
      deferredCells: resolved.deferredUpdates,
      allowDuplicates: options.mode === 'skipExisting',
    });
    if (rowIssues.length > 0) throw new InvalidPlanError(rowIssues);
  } else {
    const deferredNullableFkColsByTable = new Map<string, Set<string>>();
    for (const edge of expanded.deferredFkEdges ?? []) {
      if (!edge.nullable) continue;
      let set = deferredNullableFkColsByTable.get(edge.table);
      if (!set) {
        set = new Set<string>();
        deferredNullableFkColsByTable.set(edge.table, set);
      }
      set.add(edge.propertyName);
    }

    const pendingDeferredFkEdges: PendingDeferredFkEdge[] = [];
    const pendingDeferredFkValues: PendingDeferredFkValue[] = [];

    // Rows that `upsert` found already stored, with the only columns it may change on them
    const updatableByExistingRowId = new Map<string, ReadonlySet<string>>();
    const mayPatch = (rowId: string, column: string): boolean =>
      updatableByExistingRowId.get(rowId)?.has(column) ?? true;
    let resetStarted = false;

    const write = async (txAdapter: OrmAdapter): Promise<void> => {
      if (options?.mode === 'reset') {
        const { order } = topologicalSort(schema);
        resetStarted = true;
        await txAdapter.resetTables([...order].reverse());
      }

      for (const batch of expanded.batches) {
        const table = schema.tables.get(batch.tableName);
        if (!table) continue;

        const deferredNullableCols = deferredNullableFkColsByTable.get(batch.tableName);
        const preparedRows: PreparedRowItem[] = [];

        for (const rowSpec of batch.rows) {
          const values: Record<string, unknown> = {
            ...(resolved.valuesByRowId.get(rowSpec.rowId) ?? {}),
          };

          for (const edge of rowSpec.edges) {
            if (deferredNullableCols?.has(edge.fkColumn)) {
              values[edge.fkColumn] = null;
              pendingDeferredFkEdges.push({
                rowId: rowSpec.rowId,
                tableName: batch.tableName,
                fkColumnProp: edge.fkColumn,
                targetRowId: edge.targetRowId,
                targetTable: edge.targetTable,
                targetColumn: edge.targetColumn,
              });
              continue;
            }

            const parentRow =
              materializedByRowId.get(edge.targetRowId) ??
              resolved.valuesByRowId.get(edge.targetRowId);
            const targetKey = resolveTargetColumnKey(
              schema,
              table,
              edge.fkColumn,
              edge.targetTable,
              edge.targetColumn,
            );
            const targetVal = parentRow?.[targetKey];
            if (targetVal === undefined) {
              throw new Error(
                `Parent row "${edge.targetRowId}" (${edge.targetTable}) was not materialized before "${batch.tableName}"`,
              );
            }
            values[edge.fkColumn] = targetVal;
          }

          // Also defer any non-null generated value on a nullable circular/self-ref FK column
          if (deferredNullableCols) {
            const edgeCols = new Set(rowSpec.edges.map((e) => e.fkColumn));
            for (const colProp of deferredNullableCols) {
              if (edgeCols.has(colProp)) continue;
              const val = values[colProp];
              if (val !== null && val !== undefined) {
                pendingDeferredFkValues.push({
                  rowId: rowSpec.rowId,
                  tableName: batch.tableName,
                  columnProp: colProp,
                  value: val,
                });
                values[colProp] = null;
              }
            }
          }

          preparedRows.push({ spec: rowSpec, values });
        }

        let inserted = 0;
        let upserted = 0;
        let skipped = 0;
        const samples: Record<string, unknown>[] = [];

        // Partition into upsert groups (keyed by target and updated columns) vs insert rows
        const upsertGroups = new Map<string, UpsertGroup>();
        const insertItems: PreparedRowItem[] = [];

        for (const item of preparedRows) {
          if (
            (item.spec.kind === 'upsert' || item.spec.kind === 'upsertMany') &&
            item.spec.upsertTargetColumns &&
            item.spec.upsertTargetColumns.length > 0
          ) {
            const targetColumns = normalizeColumnPropNames(table, item.spec.upsertTargetColumns);
            const updateColumns = resolveUpsertUpdateColumns(table, item.spec, targetColumns);
            const key = `${targetColumns.join(',')}|${updateColumns.join(',')}`;
            let group = upsertGroups.get(key);
            if (!group) {
              group = { targetColumns, updateColumns, items: [] };
              upsertGroups.set(key, group);
            }
            group.items.push(item);
          } else {
            insertItems.push(item);
          }
        }

        for (const group of upsertGroups.values()) {
          const materializedItems = await runUpsertGroup(txAdapter, table, group, (item) => {
            updatableByExistingRowId.set(item.spec.rowId, new Set(group.updateColumns));
          });
          for (const [item, materialized] of materializedItems) {
            materializedByRowId.set(item.spec.rowId, materialized);
            upserted++;
            if (options?.showSamples && samples.length < 3) {
              samples.push(materialized);
            }
          }
        }

        // Uses the stored rows as they are, without overwriting edits made since
        const useExistingRows = async (
          items: Set<PreparedRowItem>,
          keyCols: readonly string[],
        ): Promise<void> => {
          const queryItems: {
            item: PreparedRowItem;
            sig: string;
            keyObj: Record<string, unknown>;
          }[] = [];
          for (const item of items) {
            const sig = buildRowKeySignature(table, item.values, keyCols);
            if (!sig) continue;
            const keyObj: Record<string, unknown> = {};
            for (const colProp of keyCols) {
              keyObj[colProp] = readRowValue(table, item.values, colProp);
            }
            queryItems.push({ item, sig, keyObj });
          }
          if (queryItems.length === 0) return;

          const existingRows = await txAdapter.findExisting({
            tableName: batch.tableName,
            matchColumns: keyCols,
            keys: queryItems.map((q) => q.keyObj),
          });
          const existingBySig = new Map<string, Record<string, unknown>>();
          for (const existing of existingRows) {
            const sig = buildRowKeySignature(table, existing, keyCols);
            if (sig) existingBySig.set(sig, existing);
          }
          for (const { item, sig } of queryItems) {
            const existing = existingBySig.get(sig);
            if (!existing) continue;
            materializedByRowId.set(item.spec.rowId, existing);
            skippedRowIds.add(item.spec.rowId);
            items.delete(item);
            skipped++;
            if (options?.showSamples && samples.length < 3) samples.push(existing);
          }
        };

        const isSkipMode = options?.mode === 'skipExisting';
        const matchBy = normalizeColumnPropNames(
          table,
          insertItems[0]?.spec.factory?.matchBy ?? [],
        );
        const isProtectedByDb = hasUniqueKey(table);
        if (isSkipMode && matchBy.length > 0 && !isUniqueKey(table, matchBy)) {
          // ON CONFLICT cannot see these duplicates, so look for the rows before inserting
          const candidates = new Set(insertItems);
          await useExistingRows(candidates, matchBy);
          insertItems.splice(0, insertItems.length, ...candidates);
        }

        if (insertItems.length > 0) {
          const returned = await txAdapter.insertBatch({
            tableName: batch.tableName,
            rows: insertItems.map((i) => i.values),
            skipExisting: isSkipMode,
          });

          if (!isSkipMode || returned.length === insertItems.length) {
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
          } else {
            // Partial or full conflict skip: match returned rows back, then hydrate skipped rows via findExisting
            const candidateKeySets = collectCandidateMatchColumnSets(table, insertItems);
            const unmatchedItems = new Set<PreparedRowItem>(insertItems);
            const unusedReturned = new Set<Record<string, unknown>>(returned);

            for (const keyCols of candidateKeySets) {
              if (unmatchedItems.size === 0 || unusedReturned.size === 0) break;
              const returnedBySig = new Map<string, Record<string, unknown>>();
              for (const retRow of unusedReturned) {
                const sig = buildRowKeySignature(table, retRow, keyCols);
                if (sig) returnedBySig.set(sig, retRow);
              }

              for (const item of Array.from(unmatchedItems)) {
                const sig = buildRowKeySignature(table, item.values, keyCols);
                if (!sig) continue;
                const found = returnedBySig.get(sig);
                if (found) {
                  materializedByRowId.set(item.spec.rowId, found);
                  unmatchedItems.delete(item);
                  unusedReturned.delete(found);
                  inserted++;
                  if (options?.showSamples && samples.length < 3) {
                    samples.push(found);
                  }
                }
              }
            }

            for (const keyCols of candidateKeySets) await useExistingRows(unmatchedItems, keyCols);

            // Fallback if any skipped row couldn't be matched (e.g. non-indexed unique)
            for (const item of unmatchedItems) {
              materializedByRowId.set(item.spec.rowId, item.values);
              skippedRowIds.add(item.spec.rowId);
              skipped++;
            }
          }
        }

        tableSummaries.push({
          tableName: batch.tableName,
          inserted,
          upserted,
          skipped,
          ...(isSkipMode && inserted > 0 && !isProtectedByDb && matchBy.length === 0
            ? { duplicatesOnRerun: true as const }
            : {}),
          ...(options?.showSamples ? { samples } : {}),
        });
      }

      // Apply deferred nullable circular/self-ref FK patches (only for non-skipped rows)
      if (pendingDeferredFkEdges.length > 0 || pendingDeferredFkValues.length > 0) {
        const fkPatchByRowId = new Map<string, Record<string, unknown>>();

        for (const edge of pendingDeferredFkEdges) {
          if (skippedRowIds.has(edge.rowId)) continue;
          if (!mayPatch(edge.rowId, edge.fkColumnProp)) continue;
          const table = schema.tables.get(edge.tableName);
          const parentRow = materializedByRowId.get(edge.targetRowId);
          if (!table || !parentRow) continue;
          const targetKey = resolveTargetColumnKey(
            schema,
            table,
            edge.fkColumnProp,
            edge.targetTable,
            edge.targetColumn,
          );
          let patch = fkPatchByRowId.get(edge.rowId);
          if (!patch) {
            patch = {};
            fkPatchByRowId.set(edge.rowId, patch);
          }
          patch[edge.fkColumnProp] = parentRow[targetKey];
        }

        for (const item of pendingDeferredFkValues) {
          if (skippedRowIds.has(item.rowId)) continue;
          if (!mayPatch(item.rowId, item.columnProp)) continue;
          let patch = fkPatchByRowId.get(item.rowId);
          if (!patch) {
            patch = {};
            fkPatchByRowId.set(item.rowId, patch);
          }
          patch[item.columnProp] = item.value;
        }

        const updatesByTable = new Map<string, UpdateRowPatch[]>();
        for (const [rowId, patchValues] of fkPatchByRowId) {
          const spec = expanded.rowsById.get(rowId);
          const materialized = materializedByRowId.get(rowId);
          if (!spec || !materialized) continue;
          const table = schema.tables.get(spec.tableName);
          if (!table) continue;
          const where = buildPkWhereClause(table, materialized);
          if (Object.keys(where).length === 0) continue;

          let list = updatesByTable.get(table.name);
          if (!list) {
            list = [];
            updatesByTable.set(table.name, list);
          }
          list.push({ where, values: patchValues });
          Object.assign(materialized, patchValues);
        }

        for (const [tableName, updates] of updatesByTable) {
          await txAdapter.updateBatch({ tableName, updates });
        }
      }

      // Apply serial-PK derived column backfills (Phase 2 deferredUpdates)
      if (resolved.deferredUpdates.length > 0 && resolved.resolveDeferred) {
        const patchesByRowId = await resolved.resolveDeferred(materializedByRowId);
        const updatesByTable = new Map<string, UpdateRowPatch[]>();

        for (const [rowId, allPatchValues] of patchesByRowId) {
          if (skippedRowIds.has(rowId)) continue;
          const patchValues = Object.fromEntries(
            Object.entries(allPatchValues).filter(([column]) => mayPatch(rowId, column)),
          );
          if (Object.keys(patchValues).length === 0) continue;
          const spec = expanded.rowsById.get(rowId);
          const materialized = materializedByRowId.get(rowId);
          if (!spec || !materialized) continue;
          const table = schema.tables.get(spec.tableName);
          if (!table) continue;

          const where = buildPkWhereClause(table, materialized);
          if (Object.keys(where).length === 0) continue;

          let list = updatesByTable.get(table.name);
          if (!list) {
            list = [];
            updatesByTable.set(table.name, list);
          }
          list.push({ where, values: patchValues });
          Object.assign(materialized, patchValues);
        }

        for (const [tableName, updates] of updatesByTable) {
          await txAdapter.updateBatch({ tableName, updates });
        }
      }
    };

    try {
      await adapter.runAtomic(write);
    } catch (err) {
      if (resetStarted && !adapter.canRollBack) {
        throw new Error(
          'Reset failed part-way and this database driver cannot roll back, so tables may be empty or partly seeded. ' +
            `Fix the cause and run the reset again. Cause: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      throw err;
    }
  }

  const totalRows = tableSummaries.reduce((sum, t) => sum + t.inserted + t.upserted, 0);
  const autoCreated = summarizeAutoParents(expanded);
  const summary: SeedSummary = {
    rootSeed: normalizedGraph.rootSeed,
    tables: tableSummaries,
    totalRows,
    ...(autoCreated.length > 0 ? { autoCreated } : {}),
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
