import type { Faker } from '@faker-js/faker';
import { type CheckExpr, columnsInCheck, parseCheck } from '../check/parse.ts';
import { checkPasses, solveChecks } from '../check/solve.ts';
import {
  type AnyDataset,
  type DatasetMatch,
  matchDataset,
  matchesDatasetFieldPattern,
} from '../factory/dataset.ts';
import {
  type ColumnMatcher,
  type MatcherGeneratorContext,
  matchColumn,
} from '../factory/matcher.ts';
import type {
  ColumnGeneratorContext,
  ColumnRule,
  FactoryDefinition,
  FactoryRegistry,
  SaltedColumnRule,
} from '../factory/types.ts';
import type { ExpandedPlan, ExpandedRowSpec } from '../graph/types.ts';
import {
  type ColumnMeta,
  isForeignKeyColumn,
  type SchemaMeta,
  type TableMeta,
} from '../schema/types.ts';
import { deriveCellSeed, deriveDatasetSeed, type SeedValue } from '../seed/hash.ts';
import {
  createPrng,
  createReusableFaker,
  type ReferenceDateInput,
  type ReusableFaker,
  resolveReferenceDate,
} from '../seed/prng.ts';
import { pickStable } from '../seed/stable-pick.ts';
import { type DatasetEntry, indexDatasetRecords } from './dataset-index.ts';
import { generateSqlFallback } from './heuristics/fallback.ts';
import { CREATION_DATE_KEYS } from './heuristics/temporal.ts';
import { coerceToDate, normalizedColumnKey } from './heuristics/utils.ts';
import { type InferredColumnRule, resolveBuiltinRule } from './infer.ts';
import { createUniqueTracker, serializeUniqueValue, type UniqueTracker } from './unique.ts';

export class CellCycleError extends Error {
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super(`Cyclic cell value dependency detected: ${cycle.join(' -> ')}`);
    this.name = 'CellCycleError';
    this.cycle = cycle;
  }
}

export interface TableRefResolver {
  resolveTableName(tableRef: unknown): string | undefined;
  resolveColumnName?(columnRef: unknown): string | undefined;
}

export interface DeferredDerivedCell {
  readonly rowId: string;
  readonly tableName: string;
  readonly columnName: string;
}

export interface ResolveGraphInput {
  readonly schema: SchemaMeta;
  readonly plan: ExpandedPlan;
  readonly rootSeed: SeedValue;
  readonly referenceDate?: ReferenceDateInput;
  readonly factories: FactoryRegistry;
  readonly matchers?: readonly ColumnMatcher[];
  readonly datasets?: readonly AnyDataset[];
  readonly uniqueTracker: UniqueTracker;
  readonly tableRefResolver?: TableRefResolver;
}

export interface ResolvedGraphResult {
  readonly valuesByRowId: ReadonlyMap<string, Record<string, unknown>>;
  /**
   * Parent or child columns that depend on a DB-assigned auto-increment PK
   * and must be backfilled with a batched UPDATE after rows insert.
   */
  readonly deferredUpdates: readonly DeferredDerivedCell[];
  /**
   * Re-evaluates only the cells in `deferredUpdates` once DB-assigned auto-increment
   * PKs have been materialized, returning updated column patches keyed by `rowId`.
   */
  readonly resolveDeferred?: (
    materializedByRowId: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  ) => Promise<ReadonlyMap<string, Record<string, unknown>>>;
}

type CellState = 'UNVISITED' | 'RESOLVING' | 'RESOLVED';

interface StackFrame {
  readonly cellKey: string;
  readonly label: string;
  tainted: boolean;
}

interface GraphEdge {
  readonly fromRowId: string;
  readonly fromTable: string;
  readonly fkColumnProp: string;
  readonly fkColumnSql: string;
  readonly toRowId: string;
  readonly toTable: string;
  readonly targetColumnProp: string;
}

interface ResolvedCellStrategy {
  readonly sourceLabel: string;
  readonly kind:
    | 'fk'
    | 'override'
    | 'autoIncrement'
    | 'factory'
    | 'matcher'
    | 'dataset'
    | 'builtin';
  readonly edge?: GraphEdge;
  readonly rule?: ColumnRule<Record<string, unknown>, unknown>;
  readonly matcher?: ColumnMatcher;
  readonly datasetMatch?: DatasetMatch;
  readonly builtin?: InferredColumnRule;
}

interface RowRules {
  readonly checks: readonly CheckExpr[];
  readonly uniqueKeys: readonly (readonly string[])[];
  /** Every column those rules mention. */
  readonly columns: readonly ColumnMeta[];
}

function findFirst<T>(items: Iterable<T>, matches: (item: T) => boolean): T | undefined {
  for (const item of items) if (matches(item)) return item;
  return undefined;
}

class PendingCellSignal {
  readonly rowId: string;
  readonly column: ColumnMeta;
  readonly startedAttempt: number;
  readonly startedPromise: Promise<unknown>;
  readonly onDatasetAttemptResolved?: (record: Record<string, unknown>) => void;

  constructor(
    rowId: string,
    column: ColumnMeta,
    startedAttempt: number,
    startedPromise: Promise<unknown>,
    onDatasetAttemptResolved?: (record: Record<string, unknown>) => void,
  ) {
    this.rowId = rowId;
    this.column = column;
    this.startedAttempt = startedAttempt;
    this.startedPromise = startedPromise;
    this.onDatasetAttemptResolved = onDatasetAttemptResolved;
  }
}

const MAX_UNIQUE_ATTEMPTS = 64;
const MAX_SUSPENSE_REPLAYS = 256;

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isSaltedRule(value: unknown): value is SaltedColumnRule<Record<string, unknown>, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'seed' in value &&
    'generate' in value &&
    typeof (value as { generate: unknown }).generate === 'function'
  );
}

function isStaticOverrideValue(value: unknown): boolean {
  return typeof value !== 'function' && !isSaltedRule(value);
}

function resolveFactoryColumnRule(
  factory: FactoryDefinition | undefined,
  column: ColumnMeta,
): ColumnRule<Record<string, unknown>, unknown> | undefined {
  if (!factory) return undefined;

  for (let i = factory.activeTraits.length - 1; i >= 0; i--) {
    const traitName = factory.activeTraits[i];
    if (!traitName) continue;
    const traitRules = factory.traits[traitName];
    if (!traitRules) continue;
    if (column.propertyName in traitRules) {
      return traitRules[column.propertyName];
    }
    if (column.name in traitRules) {
      return traitRules[column.name];
    }
  }

  if (column.propertyName in factory.columns) {
    return factory.columns[column.propertyName];
  }
  if (column.name in factory.columns) {
    return factory.columns[column.name];
  }
  return undefined;
}

function resolveTargetColumnProp(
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

function buildAdjacencyIndex(
  schema: SchemaMeta,
  plan: ExpandedPlan,
): {
  outgoing: Map<string, GraphEdge[]>;
  incoming: Map<string, GraphEdge[]>;
  fkEdgeByRowAndCol: Map<string, GraphEdge>;
} {
  const outgoing = new Map<string, GraphEdge[]>();
  const incoming = new Map<string, GraphEdge[]>();
  const fkEdgeByRowAndCol = new Map<string, GraphEdge>();

  for (const batch of plan.batches) {
    const table = schema.tables.get(batch.tableName);
    if (!table) continue;

    for (const rowSpec of batch.rows) {
      for (const rawEdge of rowSpec.edges) {
        const col = table.columns.find(
          (c) => c.propertyName === rawEdge.fkColumn || c.name === rawEdge.fkColumn,
        );
        const fkColumnProp = col?.propertyName ?? rawEdge.fkColumn;
        const fkColumnSql = col?.name ?? rawEdge.fkColumn;
        const targetColumnProp = resolveTargetColumnProp(
          schema,
          table,
          fkColumnProp,
          rawEdge.targetTable,
          rawEdge.targetColumn,
        );

        const edge: GraphEdge = {
          fromRowId: rowSpec.rowId,
          fromTable: rowSpec.tableName,
          fkColumnProp,
          fkColumnSql,
          toRowId: rawEdge.targetRowId,
          toTable: rawEdge.targetTable,
          targetColumnProp,
        };

        let outList = outgoing.get(edge.fromRowId);
        if (!outList) {
          outList = [];
          outgoing.set(edge.fromRowId, outList);
        }
        outList.push(edge);

        let inList = incoming.get(edge.toRowId);
        if (!inList) {
          inList = [];
          incoming.set(edge.toRowId, inList);
        }
        inList.push(edge);

        fkEdgeByRowAndCol.set(`${rowSpec.rowId}::${fkColumnProp}`, edge);
      }
    }
  }

  return { outgoing, incoming, fkEdgeByRowAndCol };
}

function edgeMatchesViaColumn(edge: GraphEdge, viaCol: string): boolean {
  return edge.fkColumnProp === viaCol || edge.fkColumnSql === viaCol;
}

function formatBuiltinSourceLabel(source: InferredColumnRule['source']): string {
  switch (source) {
    case 'heuristic':
      return 'built-in heuristic';
    case 'foreign_key':
      return 'foreign key';
    case 'enum':
      return 'enum';
    case 'sql_fallback':
      return 'sql fallback';
  }
}

class GraphResolutionEngine {
  private readonly schema: SchemaMeta;
  private readonly plan: ExpandedPlan;
  private readonly rootSeed: SeedValue;
  private readonly now: Date;
  private readonly matchers: readonly ColumnMatcher[];
  private readonly datasets: readonly AnyDataset[];
  private readonly tableRefResolver?: TableRefResolver;
  private uniqueTracker: UniqueTracker;

  private readonly outgoing: Map<string, GraphEdge[]>;
  private readonly incoming: Map<string, GraphEdge[]>;
  private readonly fkEdgeByRowAndCol: Map<string, GraphEdge>;
  private readonly rowOrderIndex = new Map<string, number>();

  private readonly cellStates = new Map<string, CellState>();
  private readonly cellCache = new Map<string, unknown>();
  private readonly valuesByRowId = new Map<string, Record<string, unknown>>();
  private readonly taintedCells = new Set<string>();
  private readonly deferredCellsMap = new Map<string, DeferredDerivedCell>();
  private readonly resolvingStack: StackFrame[] = [];

  private readonly loadedDatasets = new Map<string, readonly DatasetEntry[]>();
  private readonly idleFakers: ReusableFaker[] = [];
  private readonly builtinRules = new Map<ColumnMeta, InferredColumnRule>();
  private readonly creationColumns = new Map<TableMeta, ColumnMeta | null>();
  private readonly pickedDatasetRecords = new Map<string, Record<string, unknown>>();
  private readonly rowRules = new Map<TableMeta, RowRules>();
  private readonly rowProxies = new Map<string, Record<string, unknown>>();

  private knownMaterializedRows?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;

  constructor(input: ResolveGraphInput) {
    this.schema = input.schema;
    this.plan = input.plan;
    this.rootSeed = input.rootSeed;
    this.now = resolveReferenceDate(input.referenceDate);
    this.matchers = input.matchers ?? [];
    this.datasets = input.datasets ?? [];
    this.uniqueTracker = input.uniqueTracker;
    this.tableRefResolver = input.tableRefResolver;

    const adj = buildAdjacencyIndex(this.schema, this.plan);
    this.outgoing = adj.outgoing;
    this.incoming = adj.incoming;
    this.fkEdgeByRowAndCol = adj.fkEdgeByRowAndCol;

    let seq = 0;
    for (const batch of this.plan.batches) {
      for (const rowSpec of batch.rows) {
        this.rowOrderIndex.set(rowSpec.rowId, seq++);
        this.valuesByRowId.set(rowSpec.rowId, {});
      }
    }
  }

  private getTableOrThrow(tableName: string): TableMeta {
    const table = this.schema.tables.get(tableName);
    if (!table) {
      throw new Error(`Unknown table "${tableName}" during graph resolution`);
    }
    return table;
  }

  private getRowSpecOrThrow(rowId: string): ExpandedRowSpec {
    const spec = this.plan.rowsById.get(rowId);
    if (!spec) {
      throw new Error(`Unknown rowId "${rowId}" during graph resolution`);
    }
    return spec;
  }

  private resolveTableRefName(tableRef: unknown): string {
    if (typeof tableRef === 'string') return tableRef;
    const resolved = this.tableRefResolver?.resolveTableName(tableRef);
    if (resolved) return resolved;
    throw new Error(
      'Unable to resolve table reference passed to related()/children(). Pass a Drizzle table or table name.',
    );
  }

  private resolveViaColumnName(viaColumn: unknown): string | undefined {
    if (viaColumn === undefined) return undefined;
    if (typeof viaColumn === 'string') return viaColumn;
    const resolved = this.tableRefResolver?.resolveColumnName?.(viaColumn);
    if (resolved) return resolved;
    throw new Error(
      'Unable to resolve viaColumn passed to related()/children(). Pass a Drizzle column or column name.',
    );
  }

  private resolveStrategy(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    column: ColumnMeta,
  ): ResolvedCellStrategy {
    const fkEdge = this.fkEdgeByRowAndCol.get(`${rowSpec.rowId}::${column.propertyName}`);
    if (fkEdge) {
      return {
        kind: 'fk',
        sourceLabel: 'foreign key',
        edge: fkEdge,
      };
    }

    const hasOverride =
      column.propertyName in rowSpec.overrides || column.name in rowSpec.overrides;
    if (hasOverride) {
      const rule = (
        column.propertyName in rowSpec.overrides
          ? rowSpec.overrides[column.propertyName]
          : rowSpec.overrides[column.name]
      ) as ColumnRule<Record<string, unknown>, unknown>;
      return {
        kind: 'override',
        sourceLabel: 'override',
        rule,
      };
    }

    if (column.autoIncrement) {
      return {
        kind: 'autoIncrement',
        sourceLabel: 'auto-increment',
      };
    }

    const factoryRule = resolveFactoryColumnRule(rowSpec.factory, column);
    if (factoryRule !== undefined) {
      return {
        kind: 'factory',
        sourceLabel: 'factory',
        rule: factoryRule,
      };
    }

    if (this.matchers.length > 0) {
      const matcher = matchColumn(table, column, this.matchers);
      if (matcher) {
        return {
          kind: 'matcher',
          sourceLabel: 'matcher',
          matcher,
        };
      }
    }

    if (this.datasets.length > 0) {
      const datasetMatch = matchDataset(table, column, this.datasets);
      if (datasetMatch) {
        return {
          kind: 'dataset',
          sourceLabel: 'dataset',
          datasetMatch,
        };
      }
    }

    const builtin = this.getBuiltinRule(table, column);
    return {
      kind: 'builtin',
      sourceLabel: formatBuiltinSourceLabel(builtin.source),
      builtin,
    };
  }

  private markCallerTainted(): void {
    const top = this.resolvingStack[this.resolvingStack.length - 1];
    if (top) {
      top.tainted = true;
    }
  }

  private createRelatedAccessor(
    currentRowId: string,
  ): ColumnGeneratorContext<Record<string, unknown>>['related'] {
    return <TRelated = Record<string, unknown>>(
      tableRef: unknown,
      viaColumn?: unknown,
    ): TRelated => {
      const targetTableName = this.resolveTableRefName(tableRef);
      const viaCol = this.resolveViaColumnName(viaColumn);
      const currentSpec = this.getRowSpecOrThrow(currentRowId);

      // 1. Direct outgoing edges (child -> parent)
      const directOut = (this.outgoing.get(currentRowId) ?? []).filter(
        (e) => e.toTable === targetTableName && (!viaCol || edgeMatchesViaColumn(e, viaCol)),
      );
      if (directOut.length > 0) {
        const distinctTargets = Array.from(new Set(directOut.map((e) => e.toRowId)));
        if (distinctTargets.length === 1) {
          return this.getRowProxy(distinctTargets[0] as string) as TRelated;
        }
        const cols = Array.from(new Set(directOut.map((e) => e.fkColumnProp))).join(', ');
        throw new Error(
          `Ambiguous related("${targetTableName}") from "${currentSpec.tableName}" (${currentSpec.rowPath}): multiple FK columns (${cols}) match. Pass viaColumn to disambiguate.`,
        );
      }

      // 2. Direct incoming edges (1:1 peer where target holds FK back to current)
      const directIn = (this.incoming.get(currentRowId) ?? []).filter(
        (e) => e.fromTable === targetTableName && (!viaCol || edgeMatchesViaColumn(e, viaCol)),
      );
      if (directIn.length > 0) {
        const distinctSources = Array.from(new Set(directIn.map((e) => e.fromRowId)));
        if (distinctSources.length === 1) {
          return this.getRowProxy(distinctSources[0] as string) as TRelated;
        }
        throw new Error(
          `Ambiguous related("${targetTableName}") from "${currentSpec.tableName}" (${currentSpec.rowPath}): ${distinctSources.length} incoming rows found. Use children("${targetTableName}") or pass viaColumn.`,
        );
      }

      // 3. Multi-hop ancestor BFS (outgoing edges only)
      const ancestorResult = this.bfsFindRelated(currentRowId, targetTableName, viaCol, false);
      if (ancestorResult.length === 1) {
        return this.getRowProxy(ancestorResult[0] as string) as TRelated;
      }
      if (ancestorResult.length > 1) {
        throw new Error(
          `Ambiguous multi-hop related("${targetTableName}") from "${currentSpec.tableName}" (${currentSpec.rowPath}): reached ${ancestorResult.length} distinct "${targetTableName}" rows at the same depth. Pass viaColumn to disambiguate.`,
        );
      }

      // 4. Multi-hop undirected BFS (supports paths traversing incoming 1:1 edges)
      const undirectedResult = this.bfsFindRelated(currentRowId, targetTableName, viaCol, true);
      if (undirectedResult.length === 1) {
        return this.getRowProxy(undirectedResult[0] as string) as TRelated;
      }
      if (undirectedResult.length > 1) {
        throw new Error(
          `Ambiguous multi-hop related("${targetTableName}") from "${currentSpec.tableName}" (${currentSpec.rowPath}): reached ${undirectedResult.length} distinct "${targetTableName}" rows at the same depth. Pass viaColumn to disambiguate.`,
        );
      }

      throw new Error(
        `No related "${targetTableName}" row found from "${currentSpec.tableName}" (${currentSpec.rowPath})${viaCol ? ` via "${viaCol}"` : ''}`,
      );
    };
  }

  private bfsFindRelated(
    startRowId: string,
    targetTableName: string,
    viaCol: string | undefined,
    allowIncoming: boolean,
  ): readonly string[] {
    interface BfsNode {
      readonly rowId: string;
      readonly depth: number;
      readonly matchedVia: boolean;
    }

    const queue: BfsNode[] = [{ rowId: startRowId, depth: 0, matchedVia: !viaCol }];
    // Track minimum visited depth per (rowId, matchedVia) so we explore all shortest paths
    const bestDepth = new Map<string, number>();
    bestDepth.set(`${startRowId}:${!viaCol ? '1' : '0'}`, 0);

    let foundDepth: number | undefined;
    const matchedRowIds = new Set<string>();

    let head = 0;
    while (head < queue.length) {
      const current = queue[head++] as BfsNode;
      if (foundDepth !== undefined && current.depth >= foundDepth) {
        continue;
      }

      const nextDepth = current.depth + 1;
      const neighbors: { nextRowId: string; nextTable: string; edge: GraphEdge }[] = [];

      for (const edge of this.outgoing.get(current.rowId) ?? []) {
        neighbors.push({ nextRowId: edge.toRowId, nextTable: edge.toTable, edge });
      }
      if (allowIncoming) {
        for (const edge of this.incoming.get(current.rowId) ?? []) {
          neighbors.push({ nextRowId: edge.fromRowId, nextTable: edge.fromTable, edge });
        }
      }

      for (const { nextRowId, nextTable, edge } of neighbors) {
        if (nextRowId === startRowId) continue;

        const nextMatchedVia =
          current.matchedVia || (viaCol !== undefined && edgeMatchesViaColumn(edge, viaCol));

        if (nextTable === targetTableName && nextMatchedVia) {
          foundDepth = nextDepth;
          matchedRowIds.add(nextRowId);
          continue;
        }

        const stateKey = `${nextRowId}:${nextMatchedVia ? '1' : '0'}`;
        const prevDepth = bestDepth.get(stateKey);
        if (prevDepth !== undefined && prevDepth < nextDepth) {
          continue;
        }
        bestDepth.set(stateKey, nextDepth);
        queue.push({ rowId: nextRowId, depth: nextDepth, matchedVia: nextMatchedVia });
      }
    }

    return Array.from(matchedRowIds);
  }

  private createChildrenAccessor(
    currentRowId: string,
  ): ColumnGeneratorContext<Record<string, unknown>>['children'] {
    return <TChild = Record<string, unknown>>(
      tableRef: unknown,
      viaColumn?: unknown,
    ): readonly TChild[] => {
      const targetTableName = this.resolveTableRefName(tableRef);
      const viaCol = this.resolveViaColumnName(viaColumn);
      const currentSpec = this.getRowSpecOrThrow(currentRowId);

      const matching = (this.incoming.get(currentRowId) ?? []).filter(
        (e) => e.fromTable === targetTableName && (!viaCol || edgeMatchesViaColumn(e, viaCol)),
      );

      if (!viaCol && matching.length > 0) {
        const distinctFkCols = Array.from(new Set(matching.map((e) => e.fkColumnProp)));
        if (distinctFkCols.length > 1) {
          throw new Error(
            `Ambiguous children("${targetTableName}") on "${currentSpec.tableName}" (${currentSpec.rowPath}): multiple FK columns (${distinctFkCols.join(', ')}) reference "${currentSpec.tableName}". Pass viaColumn to disambiguate.`,
          );
        }
      }

      const seen = new Set<string>();
      const proxies: TChild[] = [];
      for (const edge of matching) {
        if (seen.has(edge.fromRowId)) continue;
        seen.add(edge.fromRowId);
        proxies.push(this.getRowProxy(edge.fromRowId) as TChild);
      }
      return proxies;
    };
  }

  private getRowProxy(rowId: string): Record<string, unknown> {
    const existing = this.rowProxies.get(rowId);
    if (existing) return existing;

    const rowSpec = this.getRowSpecOrThrow(rowId);
    const table = this.getTableOrThrow(rowSpec.tableName);
    const colByKey = new Map<string, ColumnMeta>();
    for (const col of table.columns) {
      colByKey.set(col.propertyName, col);
      colByKey.set(col.name, col);
    }

    const proxy = new Proxy<Record<string, unknown>>(
      {},
      {
        get: (_target, prop) => {
          if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') {
            return undefined;
          }
          const col = colByKey.get(prop);
          if (!col) return undefined;
          return this.readCellSync(rowId, col);
        },
        has: (_target, prop) => typeof prop === 'string' && colByKey.has(prop),
        ownKeys: () => table.columns.map((c) => c.propertyName),
        getOwnPropertyDescriptor: (_target, prop) => {
          if (typeof prop !== 'string') return undefined;
          const col = colByKey.get(prop);
          if (!col) return undefined;
          return {
            enumerable: true,
            configurable: true,
            value: this.readCellSync(rowId, col),
          };
        },
      },
    );

    this.rowProxies.set(rowId, proxy);
    return proxy;
  }

  private gatherDatasetConstraints(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    dataset: AnyDataset,
  ): Record<string, unknown> {
    const constraints: Record<string, unknown> = {};

    for (const [fieldKey, pattern] of Object.entries(dataset.fields)) {
      if (pattern === undefined) continue;

      for (const col of table.columns) {
        if (!matchesDatasetFieldPattern(table, col, pattern)) continue;

        // 1. Static explicit override on this row (never invoke generators!)
        const hasPropOverride = col.propertyName in rowSpec.overrides;
        const hasSqlOverride = col.name in rowSpec.overrides;
        if (hasPropOverride || hasSqlOverride) {
          const raw = hasPropOverride
            ? rowSpec.overrides[col.propertyName]
            : rowSpec.overrides[col.name];
          if (isStaticOverrideValue(raw)) {
            constraints[fieldKey] = raw;
            break;
          }
        }

        // 2. Bound FK edge whose parent target column has an explicit static override
        const fkEdge = this.fkEdgeByRowAndCol.get(`${rowSpec.rowId}::${col.propertyName}`);
        if (fkEdge) {
          const parentSpec = this.plan.rowsById.get(fkEdge.toRowId);
          if (parentSpec) {
            const parentTable = this.schema.tables.get(parentSpec.tableName);
            const parentCol = parentTable?.columns.find(
              (c) =>
                c.propertyName === fkEdge.targetColumnProp || c.name === fkEdge.targetColumnProp,
            );
            const hasParentProp = parentCol
              ? parentCol.propertyName in parentSpec.overrides
              : false;
            const hasParentSql = parentCol ? parentCol.name in parentSpec.overrides : false;
            if (parentCol && (hasParentProp || hasParentSql)) {
              const rawParent = hasParentProp
                ? parentSpec.overrides[parentCol.propertyName]
                : parentSpec.overrides[parentCol.name];
              if (isStaticOverrideValue(rawParent)) {
                constraints[fieldKey] = rawParent;
                break;
              }
            }
          }
        }
      }
    }

    return constraints;
  }

  /**
   * Lends a Faker to one generator call. Generators can nest (reading `row.x` may generate `x`), so
   * each call in progress holds its own. An async generator keeps its Faker for good, because it may
   * still be using it while other cells resolve.
   */
  private withFaker(seed: number, generate: (faker: Faker) => unknown): unknown {
    const lent = this.idleFakers.pop() ?? createReusableFaker();
    lent.reset(seed, this.now);
    let isAsync = false;
    try {
      const value = generate(lent.faker);
      isAsync = isPromiseLike(value);
      return value;
    } finally {
      if (!isAsync) this.idleFakers.push(lent);
    }
  }

  private getBuiltinRule(table: TableMeta, column: ColumnMeta): InferredColumnRule {
    let rule = this.builtinRules.get(column);
    if (!rule) {
      rule = resolveBuiltinRule(table, column);
      this.builtinRules.set(column, rule);
    }
    return rule;
  }

  private produceDatasetAttempt(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    datasetMatch: DatasetMatch,
    attempt: number,
  ): { value: unknown; commitRecord?: () => void } {
    const { dataset, fieldKey } = datasetMatch;
    const cacheKey = `${rowSpec.rowId}::${dataset.name}`;

    if (attempt === 0) {
      const cached = this.pickedDatasetRecords.get(cacheKey);
      if (cached) {
        return { value: cached[fieldKey] };
      }
    }

    const constraints = this.gatherDatasetConstraints(rowSpec, table, dataset);
    const datasetId =
      dataset.seed !== undefined ? `${dataset.name}@${String(dataset.seed)}` : dataset.name;
    const dsSeed = deriveDatasetSeed({
      rootSeed: this.rootSeed,
      rowPath: attempt > 0 ? `${rowSpec.rowPath}#retry:${attempt}` : rowSpec.rowPath,
      table: table.name,
      datasetName: datasetId,
      tableSalt: rowSpec.factory?.seed,
    });
    if (dataset.pick) {
      const result = dataset.pick(constraints, createPrng(dsSeed));
      if (isPromiseLike(result)) {
        const promise = Promise.resolve(result).then((rec) => {
          const record = rec as Record<string, unknown>;
          return { __datasetRecord: record, value: record[fieldKey] };
        });
        return { value: promise };
      }
      const record = result as Record<string, unknown>;
      return {
        value: record[fieldKey],
        commitRecord: () => {
          this.pickedDatasetRecords.set(cacheKey, record);
        },
      };
    }

    const pickFromRecords = (
      records: readonly DatasetEntry[],
    ): { record: Record<string, unknown>; value: unknown } => {
      if (records.length === 0) {
        throw new Error(`Dataset "${dataset.name}" loaded an empty records array`);
      }
      const entries = Object.entries(constraints);
      const filtered =
        entries.length === 0
          ? records
          : records.filter(({ record }) => entries.every(([k, v]) => record[k] === v));
      if (filtered.length === 0) {
        throw new Error(
          `Dataset "${dataset.name}" has no records matching constraints ${JSON.stringify(constraints)} for table "${table.name}"`,
        );
      }
      const [picked] = pickStable(filtered, 1, dsSeed, (entry) => entry.key);
      const { record } = picked as DatasetEntry;
      return { record, value: record[fieldKey] };
    };

    const existingLoaded = this.loadedDatasets.get(dataset.name);
    if (existingLoaded) {
      const { record, value } = pickFromRecords(existingLoaded);
      return {
        value,
        commitRecord: () => {
          this.pickedDatasetRecords.set(cacheKey, record);
        },
      };
    }

    if (typeof dataset.records === 'function') {
      const loaded = dataset.records();
      if (isPromiseLike(loaded)) {
        const promise = Promise.resolve(loaded).then((arr) => {
          const list = indexDatasetRecords(dataset, arr as readonly Record<string, unknown>[]);
          this.loadedDatasets.set(dataset.name, list);
          const { record, value } = pickFromRecords(list);
          return { __datasetRecord: record, value };
        });
        return { value: promise };
      }
      const list = indexDatasetRecords(dataset, loaded as readonly Record<string, unknown>[]);
      this.loadedDatasets.set(dataset.name, list);
      const { record, value } = pickFromRecords(list);
      return {
        value,
        commitRecord: () => {
          this.pickedDatasetRecords.set(cacheKey, record);
        },
      };
    }

    const staticList = indexDatasetRecords(
      dataset,
      (dataset.records ?? []) as readonly Record<string, unknown>[],
    );
    this.loadedDatasets.set(dataset.name, staticList);
    const { record, value } = pickFromRecords(staticList);
    return {
      value,
      commitRecord: () => {
        this.pickedDatasetRecords.set(cacheKey, record);
      },
    };
  }

  private produceCellAttempt(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    column: ColumnMeta,
    strategy: ResolvedCellStrategy,
    attempt: number,
  ): { value: unknown; commitRecord?: () => void } {
    if (strategy.kind === 'fk' && strategy.edge) {
      const parentTable = this.getTableOrThrow(strategy.edge.toTable);
      const targetCol = parentTable.columns.find(
        (c) =>
          c.propertyName === strategy.edge?.targetColumnProp ||
          c.name === strategy.edge?.targetColumnProp,
      );
      if (!targetCol) {
        throw new Error(
          `Target column "${strategy.edge.targetColumnProp}" not found on table "${parentTable.name}"`,
        );
      }
      return { value: this.readCellSync(strategy.edge.toRowId, targetCol) };
    }

    if (strategy.kind === 'autoIncrement') {
      const materialized = this.knownMaterializedRows?.get(rowSpec.rowId);
      if (materialized && column.propertyName in materialized) {
        return { value: materialized[column.propertyName] };
      }
      this.markCallerTainted();
      const seq = this.rowOrderIndex.get(rowSpec.rowId) ?? 0;
      return { value: seq + 1 };
    }

    if (strategy.kind === 'override' || strategy.kind === 'factory') {
      const rule = strategy.rule;
      const columnSalt = isSaltedRule(rule) ? rule.seed : undefined;
      const generator = isSaltedRule(rule)
        ? rule.generate
        : typeof rule === 'function'
          ? (rule as (ctx: ColumnGeneratorContext<Record<string, unknown>>) => unknown)
          : null;

      if (!generator) {
        return { value: rule };
      }

      const seed = deriveCellSeed({
        rootSeed: this.rootSeed,
        rowPath: attempt > 0 ? `${rowSpec.rowPath}#retry:${attempt}` : rowSpec.rowPath,
        table: table.name,
        column: column.name,
        tableSalt: rowSpec.factory?.seed,
        columnSalt,
      });

      const ctx: Omit<ColumnGeneratorContext<Record<string, unknown>>, 'faker'> = {
        now: new Date(this.now.getTime()),
        row: this.getRowProxy(rowSpec.rowId),
        related: this.createRelatedAccessor(rowSpec.rowId),
        children: this.createChildrenAccessor(rowSpec.rowId),
        index: rowSpec.index,
        rowPath: rowSpec.rowPath,
      };

      return { value: this.withFaker(seed, (faker) => generator({ ...ctx, faker })) };
    }

    if (strategy.kind === 'matcher' && strategy.matcher) {
      const seed = deriveCellSeed({
        rootSeed: this.rootSeed,
        rowPath: attempt > 0 ? `${rowSpec.rowPath}#retry:${attempt}` : rowSpec.rowPath,
        table: table.name,
        column: column.name,
        tableSalt: rowSpec.factory?.seed,
        columnSalt: strategy.matcher.seed,
      });

      const { matcher } = strategy;
      const ctx: Omit<MatcherGeneratorContext, 'faker'> = {
        now: new Date(this.now.getTime()),
        row: this.getRowProxy(rowSpec.rowId),
        related: this.createRelatedAccessor(rowSpec.rowId),
        children: this.createChildrenAccessor(rowSpec.rowId),
        index: rowSpec.index,
        rowPath: rowSpec.rowPath,
        table,
        column,
      };

      return { value: this.withFaker(seed, (faker) => matcher.generate({ ...ctx, faker })) };
    }

    if (strategy.kind === 'dataset' && strategy.datasetMatch) {
      return this.produceDatasetAttempt(rowSpec, table, strategy.datasetMatch, attempt);
    }

    const builtin = strategy.builtin ?? this.getBuiltinRule(table, column);
    const seed = deriveCellSeed({
      rootSeed: this.rootSeed,
      rowPath: attempt > 0 ? `${rowSpec.rowPath}#retry:${attempt}` : rowSpec.rowPath,
      table: table.name,
      column: column.name,
      tableSalt: rowSpec.factory?.seed,
    });

    const value = this.withFaker(seed, (faker) =>
      builtin.generate({
        faker,
        now: new Date(this.now.getTime()),
        row: this.getRowProxy(rowSpec.rowId),
        table,
        column,
        attempt,
      }),
    );
    const parentCreated = builtin.moveAfter && this.latestParentCreation(rowSpec);
    return {
      value: parentCreated ? builtin.moveAfter?.(value, parentCreated, this.now) : value,
    };
  }

  /** A row cannot be older than the rows it belongs to. */
  private latestParentCreation(rowSpec: ExpandedRowSpec): Date | undefined {
    let latest: Date | undefined;
    for (const { targetRowId, targetTable } of rowSpec.edges) {
      if (targetRowId === rowSpec.rowId) continue;
      const column = this.getCreationColumn(this.getTableOrThrow(targetTable));
      if (!column) continue;
      // The parent's date may itself be derived from this row
      if (this.cellStates.get(`${targetRowId}::${column.propertyName}`) === 'RESOLVING') continue;
      let value: unknown;
      try {
        value = this.readCellSync(targetRowId, column);
      } catch (err) {
        if (err instanceof CellCycleError) continue;
        throw err;
      }
      const created = coerceToDate(value, new Date(0));
      if (!latest || created > latest) latest = created;
    }
    return latest;
  }

  private getCreationColumn(table: TableMeta): ColumnMeta | undefined {
    let column = this.creationColumns.get(table);
    if (column === undefined) {
      column =
        CREATION_DATE_KEYS.map((key) =>
          table.columns.find(
            (c) =>
              normalizedColumnKey(c) === key &&
              ['datetime', 'date', 'string'].includes(c.dataType.kind),
          ),
        ).find((c) => c !== undefined) ?? null;
      this.creationColumns.set(table, column);
    }
    return column ?? undefined;
  }

  private finalizeCell(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    column: ColumnMeta,
    strategy: ResolvedCellStrategy,
    value: unknown,
    tainted: boolean,
  ): void {
    const cellKey = `${rowSpec.rowId}::${column.propertyName}`;
    this.cellCache.set(cellKey, value);
    this.cellStates.set(cellKey, 'RESOLVED');

    const shouldPersistInInsertRow = strategy.kind !== 'fk' && strategy.kind !== 'autoIncrement';
    if (shouldPersistInInsertRow) {
      const rowValues = this.valuesByRowId.get(rowSpec.rowId);
      if (rowValues) {
        rowValues[column.propertyName] = value;
      }
    }

    if (tainted) {
      this.taintedCells.add(cellKey);
      if (shouldPersistInInsertRow && !this.knownMaterializedRows) {
        this.deferredCellsMap.set(cellKey, {
          rowId: rowSpec.rowId,
          tableName: table.name,
          columnName: column.propertyName,
        });
      }
    }

    // Claim dynamic unique overrides so later generated rows won't collide with them
    if (column.unique && strategy.kind === 'override' && value !== null && value !== undefined) {
      const constraintKey = `${table.name}.${column.name}`;
      this.uniqueTracker.tryClaim(constraintKey, serializeUniqueValue(value));
    }
  }

  private tryClaimUniqueIfNeeded(
    table: TableMeta,
    column: ColumnMeta,
    strategy: ResolvedCellStrategy,
    candidate: unknown,
  ): boolean {
    if (
      !column.unique ||
      strategy.kind === 'override' ||
      strategy.kind === 'fk' ||
      strategy.kind === 'autoIncrement'
    ) {
      return true;
    }
    if (candidate === null || candidate === undefined) {
      return true;
    }
    const constraintKey = `${table.name}.${column.name}`;
    return this.uniqueTracker.tryClaim(constraintKey, serializeUniqueValue(candidate));
  }

  private readCellSync(rowId: string, column: ColumnMeta): unknown {
    const rowSpec = this.getRowSpecOrThrow(rowId);
    const table = this.getTableOrThrow(rowSpec.tableName);
    const cellKey = `${rowId}::${column.propertyName}`;
    const state = this.cellStates.get(cellKey) ?? 'UNVISITED';

    if (state === 'RESOLVED') {
      if (this.taintedCells.has(cellKey)) {
        this.markCallerTainted();
      }
      return this.cellCache.get(cellKey);
    }

    const strategy = this.resolveStrategy(rowSpec, table, column);
    const frameLabel = `${table.name}#${rowSpec.index}.${column.propertyName} (${strategy.sourceLabel})`;

    if (state === 'RESOLVING') {
      const cycleStart = this.resolvingStack.findIndex((f) => f.cellKey === cellKey);
      const cycle =
        cycleStart >= 0
          ? [...this.resolvingStack.slice(cycleStart).map((f) => f.label), frameLabel]
          : [frameLabel, frameLabel];
      throw new CellCycleError(cycle);
    }

    const frame: StackFrame = {
      cellKey,
      label: frameLabel,
      tainted: false,
    };
    this.cellStates.set(cellKey, 'RESOLVING');
    this.resolvingStack.push(frame);

    try {
      const maxAttempts =
        column.unique &&
        strategy.kind !== 'override' &&
        strategy.kind !== 'fk' &&
        strategy.kind !== 'autoIncrement'
          ? MAX_UNIQUE_ATTEMPTS
          : 1;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        frame.tainted = false;
        const { value, commitRecord } = this.produceCellAttempt(
          rowSpec,
          table,
          column,
          strategy,
          attempt,
        );

        if (isPromiseLike(value)) {
          // Pop before unwinding to resolveCellAsync; JS event loop ensures resolveCellAsync
          // synchronously re-pushes this frame before any microtask continuation runs.
          this.resolvingStack.pop();
          this.cellStates.set(cellKey, 'UNVISITED');
          const datasetCacheKey =
            strategy.kind === 'dataset' && strategy.datasetMatch
              ? `${rowSpec.rowId}::${strategy.datasetMatch.dataset.name}`
              : undefined;
          throw new PendingCellSignal(
            rowId,
            column,
            attempt,
            value,
            datasetCacheKey
              ? (record) => {
                  this.pickedDatasetRecords.set(datasetCacheKey, record);
                }
              : undefined,
          );
        }

        if (this.tryClaimUniqueIfNeeded(table, column, strategy, value)) {
          commitRecord?.();
          this.resolvingStack.pop();
          this.finalizeCell(rowSpec, table, column, strategy, value, frame.tainted);
          if (frame.tainted) {
            this.markCallerTainted();
          }
          return value;
        }
      }

      throw new Error(
        `Failed to generate a unique value for "${table.name}.${column.name}" after ${maxAttempts} attempts. It may allow fewer different values than the rows you asked for.`,
      );
    } catch (err) {
      // Ensure frame is cleaned up if it's still on the stack (not already popped by PendingCellSignal)
      if (this.resolvingStack[this.resolvingStack.length - 1] === frame) {
        this.resolvingStack.pop();
        this.cellStates.set(cellKey, 'UNVISITED');
      }
      throw err;
    }
  }

  private async resolveCellAsync(
    rowId: string,
    column: ColumnMeta,
    initialPending?: PendingCellSignal,
  ): Promise<unknown> {
    const rowSpec = this.getRowSpecOrThrow(rowId);
    const table = this.getTableOrThrow(rowSpec.tableName);
    const cellKey = `${rowId}::${column.propertyName}`;

    if (this.cellStates.get(cellKey) === 'RESOLVED') {
      return this.cellCache.get(cellKey);
    }

    const strategy = this.resolveStrategy(rowSpec, table, column);
    const frameLabel = `${table.name}#${rowSpec.index}.${column.propertyName} (${strategy.sourceLabel})`;

    if (this.cellStates.get(cellKey) === 'RESOLVING') {
      const cycleStart = this.resolvingStack.findIndex((f) => f.cellKey === cellKey);
      const cycle =
        cycleStart >= 0
          ? [...this.resolvingStack.slice(cycleStart).map((f) => f.label), frameLabel]
          : [frameLabel, frameLabel];
      throw new CellCycleError(cycle);
    }

    const frame: StackFrame = {
      cellKey,
      label: frameLabel,
      tainted: false,
    };
    this.cellStates.set(cellKey, 'RESOLVING');
    this.resolvingStack.push(frame);

    const maxAttempts =
      column.unique &&
      strategy.kind !== 'override' &&
      strategy.kind !== 'fk' &&
      strategy.kind !== 'autoIncrement'
        ? MAX_UNIQUE_ATTEMPTS
        : 1;

    let attempt = initialPending ? initialPending.startedAttempt : 0;
    let pendingPromise: Promise<unknown> | undefined = initialPending?.startedPromise;
    let onDatasetResolved = initialPending?.onDatasetAttemptResolved;
    let replays = 0;

    try {
      while (attempt < maxAttempts) {
        frame.tainted = false;
        try {
          let resolvedValue: unknown;
          let commitRecord: (() => void) | undefined;

          if (pendingPromise) {
            const awaited = await pendingPromise;
            pendingPromise = undefined;
            if (typeof awaited === 'object' && awaited !== null && '__datasetRecord' in awaited) {
              const wrapped = awaited as {
                __datasetRecord: Record<string, unknown>;
                value: unknown;
              };
              resolvedValue = wrapped.value;
              const cb = onDatasetResolved;
              commitRecord = cb ? () => cb(wrapped.__datasetRecord) : undefined;
            } else {
              resolvedValue = awaited;
            }
            onDatasetResolved = undefined;
          } else {
            const produced = this.produceCellAttempt(rowSpec, table, column, strategy, attempt);
            if (isPromiseLike(produced.value)) {
              const awaited = await produced.value;
              if (typeof awaited === 'object' && awaited !== null && '__datasetRecord' in awaited) {
                const wrapped = awaited as {
                  __datasetRecord: Record<string, unknown>;
                  value: unknown;
                };
                resolvedValue = wrapped.value;
                const dsKey =
                  strategy.kind === 'dataset' && strategy.datasetMatch
                    ? `${rowSpec.rowId}::${strategy.datasetMatch.dataset.name}`
                    : undefined;
                commitRecord = dsKey
                  ? () => {
                      this.pickedDatasetRecords.set(dsKey, wrapped.__datasetRecord);
                    }
                  : undefined;
              } else {
                resolvedValue = awaited;
                commitRecord = produced.commitRecord;
              }
            } else {
              resolvedValue = produced.value;
              commitRecord = produced.commitRecord;
            }
          }

          if (this.tryClaimUniqueIfNeeded(table, column, strategy, resolvedValue)) {
            commitRecord?.();
            this.resolvingStack.pop();
            this.finalizeCell(rowSpec, table, column, strategy, resolvedValue, frame.tainted);
            if (frame.tainted) {
              this.markCallerTainted();
            }
            return resolvedValue;
          }

          attempt++;
        } catch (err) {
          if (err instanceof PendingCellSignal) {
            replays++;
            if (replays > MAX_SUSPENSE_REPLAYS) {
              throw new Error(
                `Exceeded max async replay limit (${MAX_SUSPENSE_REPLAYS}) while resolving "${table.name}.${column.propertyName}"`,
              );
            }
            // Keep current frame on resolvingStack while awaiting dependency so async cycles are caught!
            await this.resolveCellAsync(err.rowId, err.column, err);
            // Replay current attempt with the exact same deterministic cellSeed
            pendingPromise = undefined;
            onDatasetResolved = undefined;
            continue;
          }
          throw err;
        }
      }

      throw new Error(
        `Failed to generate a unique value for "${table.name}.${column.name}" after ${maxAttempts} attempts. It may allow fewer different values than the rows you asked for.`,
      );
    } catch (err) {
      if (this.resolvingStack[this.resolvingStack.length - 1] === frame) {
        this.resolvingStack.pop();
        this.cellStates.set(cellKey, 'UNVISITED');
      }
      throw err;
    }
  }

  private preclaimStaticUniqueOverrides(): void {
    for (const batch of this.plan.batches) {
      const table = this.getTableOrThrow(batch.tableName);
      for (const rowSpec of batch.rows) {
        for (const col of table.columns) {
          if (!col.unique) continue;
          const hasProp = col.propertyName in rowSpec.overrides;
          const hasSql = col.name in rowSpec.overrides;
          if (!hasProp && !hasSql) continue;
          const raw = hasProp ? rowSpec.overrides[col.propertyName] : rowSpec.overrides[col.name];
          if (isStaticOverrideValue(raw) && raw !== null && raw !== undefined) {
            this.uniqueTracker.tryClaim(`${table.name}.${col.name}`, serializeUniqueValue(raw));
          }
        }
      }
    }
  }

  private getRowRules(table: TableMeta): RowRules {
    let rules = this.rowRules.get(table);
    if (!rules) {
      const checks = (table.checks ?? []).map(parseCheck).filter((c) => c !== undefined);
      const uniqueKeys = [
        ...(table.compositeUniqueKeys ?? []),
        ...(table.expressionUniqueKeys ?? []),
      ];
      if (table.compositePrimaryKey) uniqueKeys.push(table.compositePrimaryKey);
      const names = new Set(uniqueKeys.flat());
      for (const check of checks) columnsInCheck(check, names);
      const columns = table.columns.filter((c) => names.has(c.name) || names.has(c.propertyName));
      rules = { checks, uniqueKeys, columns };
      this.rowRules.set(table, rules);
    }
    return rules;
  }

  /**
   * Cells are generated one by one, but CHECK constraints and multi-column unique keys are about the
   * whole row. When a row breaks one, this changes the values Thulir chose, never the user's.
   */
  private async applyRowRules(rowSpec: ExpandedRowSpec, table: TableMeta): Promise<void> {
    const { checks, uniqueKeys, columns } = this.getRowRules(table);
    if (columns.length === 0) return;

    const original = new Map<string, unknown>();
    const free = new Map<string, ColumnMeta>();
    for (const column of columns) {
      original.set(column.name, (await this.resolveCellAsync(rowSpec.rowId, column)) ?? null);
      // Only a real parent row can fill a foreign key
      const isBuiltin = this.resolveStrategy(rowSpec, table, column).kind === 'builtin';
      if (isBuiltin && !isForeignKeyColumn(table, column)) {
        free.set(column.name, column);
      }
    }

    const passesChecks = (row: ReadonlyMap<string, unknown>): boolean =>
      checks.every((check) => checkPasses(check, row) === true);
    const claimKeys = (row: ReadonlyMap<string, unknown>): readonly [string, string][] => {
      const claims: [string, string][] = [];
      for (const column of columns) {
        const value = row.get(column.name);
        if (column.unique && value !== null && value !== original.get(column.name)) {
          claims.push([`${table.name}.${column.name}`, serializeUniqueValue(value)]);
        }
      }
      for (const key of uniqueKeys) {
        const parts = key.map((name) => this.describeKeyPart(rowSpec, table, name, row));
        if (parts.every((part) => part !== undefined)) {
          claims.push([`${table.name}(${key.join(',')})`, parts.join('|')]);
        }
      }
      return claims;
    };
    const isFree = (row: ReadonlyMap<string, unknown>): boolean =>
      claimKeys(row).every(([key, value]) => !this.uniqueTracker.isClaimed(key, value));

    let chosen: ReadonlyMap<string, unknown> = original;
    if (!passesChecks(original) || !isFree(original)) {
      const seedFor = (label: string): number =>
        deriveCellSeed({
          rootSeed: this.rootSeed,
          rowPath: `${rowSpec.rowPath}#row`,
          table: table.name,
          column: label,
          tableSalt: rowSpec.factory?.seed,
        });
      const fresh = (column: ColumnMeta, attempt: number): unknown =>
        this.generateFreshValue(
          rowSpec,
          table,
          column,
          attempt,
          seedFor(`${column.name}#${attempt}`),
        );
      const solve = (row: ReadonlyMap<string, unknown>) =>
        solveChecks(checks, row, {
          freeColumn: (name) => free.get(name),
          fresh,
          prng: createPrng(seedFor('$checks')),
        });
      chosen =
        findFirst(solve(original), isFree) ??
        findFirst(this.varyUniqueKeys(uniqueKeys, original, free, fresh), (row) => {
          return passesChecks(row) && isFree(row);
        }) ??
        this.repairBoth(this.varyUniqueKeys(uniqueKeys, original, free, fresh), solve, isFree) ??
        findFirst(solve(original), () => true) ??
        original;
    }

    for (const [key, value] of claimKeys(chosen)) this.uniqueTracker.tryClaim(key, value);
    for (const [name, column] of free) {
      const value = chosen.get(name);
      if (value === original.get(name)) continue;
      const cellKey = `${rowSpec.rowId}::${column.propertyName}`;
      this.cellCache.set(cellKey, value);
      this.taintedCells.delete(cellKey);
      this.deferredCellsMap.delete(cellKey);
      const rowValues = this.valuesByRowId.get(rowSpec.rowId);
      if (rowValues) rowValues[column.propertyName] = value;
    }
  }

  /** For rows that break a CHECK and a unique key at once: varies the key, then solves the checks. */
  private repairBoth(
    varied: Iterable<ReadonlyMap<string, unknown>>,
    solve: (row: ReadonlyMap<string, unknown>) => Iterable<ReadonlyMap<string, unknown>>,
    isFree: (row: ReadonlyMap<string, unknown>) => boolean,
  ): ReadonlyMap<string, unknown> | undefined {
    let attempts = 0;
    for (const row of varied) {
      const solved = findFirst(solve(row), () => true);
      if (solved && isFree(solved)) return solved;
      if (++attempts >= 16) return undefined;
    }
    return undefined;
  }

  /** Undefined for null, because nulls never collide in a unique key. */
  private describeKeyPart(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    name: string,
    row: ReadonlyMap<string, unknown>,
  ): string | undefined {
    const column = table.columns.find((c) => c.name === name || c.propertyName === name);
    if (!column) return undefined;
    const edge = this.fkEdgeByRowAndCol.get(`${rowSpec.rowId}::${column.propertyName}`);
    if (edge) return `row:${edge.toRowId}`;
    const value = row.get(column.name);
    return value === null || value === undefined ? undefined : serializeUniqueValue(value);
  }

  private *varyUniqueKeys(
    keys: readonly (readonly string[])[],
    row: ReadonlyMap<string, unknown>,
    free: ReadonlyMap<string, ColumnMeta>,
    fresh: (column: ColumnMeta, attempt: number) => unknown,
  ): Generator<ReadonlyMap<string, unknown>> {
    for (let attempt = 1; attempt <= MAX_UNIQUE_ATTEMPTS; attempt++) {
      const next = new Map(row);
      for (const key of keys) {
        const column = [...key]
          .reverse()
          .map((name) => free.get(name))
          .find((c) => c !== undefined);
        if (!column) continue;
        const variants = column.dataType.kind === 'enum' ? column.dataType.variants : undefined;
        next.set(
          column.name,
          variants ? variants[(attempt - 1) % variants.length] : fresh(column, attempt),
        );
      }
      yield next;
    }
  }

  private generateFreshValue(
    rowSpec: ExpandedRowSpec,
    table: TableMeta,
    column: ColumnMeta,
    attempt: number,
    seed: number,
  ): unknown {
    return this.withFaker(seed, (faker) => {
      const ctx = {
        faker,
        now: new Date(this.now.getTime()),
        row: this.getRowProxy(rowSpec.rowId),
        table,
        column,
        attempt,
      };
      // Late attempts leave the realistic values, which may come from a short list
      const value =
        attempt > MAX_UNIQUE_ATTEMPTS / 2 ? null : this.getBuiltinRule(table, column).generate(ctx);
      return value ?? generateSqlFallback(column.dataType, ctx);
    });
  }

  async resolveAll(): Promise<ResolvedGraphResult> {
    this.preclaimStaticUniqueOverrides();

    // Before everything else, so derived values are computed from the final ones
    for (const batch of this.plan.batches) {
      const table = this.getTableOrThrow(batch.tableName);
      for (const rowSpec of batch.rows) await this.applyRowRules(rowSpec, table);
    }

    for (const batch of this.plan.batches) {
      const table = this.getTableOrThrow(batch.tableName);
      for (const rowSpec of batch.rows) {
        for (const column of table.columns) {
          const strategy = this.resolveStrategy(rowSpec, table, column);
          if (strategy.kind === 'fk' || strategy.kind === 'autoIncrement') {
            continue;
          }
          await this.resolveCellAsync(rowSpec.rowId, column);
        }
      }
    }

    const deferredUpdates = Array.from(this.deferredCellsMap.values());

    return {
      valuesByRowId: this.valuesByRowId,
      deferredUpdates,
      resolveDeferred: async (materializedByRowId) =>
        this.recomputeDeferred(deferredUpdates, materializedByRowId),
    };
  }

  private async recomputeDeferred(
    deferredUpdates: readonly DeferredDerivedCell[],
    materializedByRowId: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  ): Promise<ReadonlyMap<string, Record<string, unknown>>> {
    if (deferredUpdates.length === 0) {
      return new Map();
    }

    this.knownMaterializedRows = materializedByRowId;

    // Build a fresh UniqueTracker seeded only with non-deferred unique values
    const deferredKeySet = new Set(deferredUpdates.map((d) => `${d.rowId}::${d.columnName}`));
    const freshTracker = createUniqueTracker();
    for (const batch of this.plan.batches) {
      const table = this.getTableOrThrow(batch.tableName);
      for (const rowSpec of batch.rows) {
        for (const col of table.columns) {
          if (!col.unique) continue;
          const cellKey = `${rowSpec.rowId}::${col.propertyName}`;
          if (deferredKeySet.has(cellKey)) continue;
          const val = this.cellCache.get(cellKey);
          if (val !== null && val !== undefined) {
            freshTracker.tryClaim(`${table.name}.${col.name}`, serializeUniqueValue(val));
          }
        }
      }
    }
    this.uniqueTracker = freshTracker;

    // Reset all tainted cells (including bound FK caches & autoIncrement placeholders) back to UNVISITED
    for (const key of this.taintedCells) {
      this.cellStates.set(key, 'UNVISITED');
      this.cellCache.delete(key);
    }
    // Also clear cached autoIncrement and FK cells so they read real materialized DB PKs
    for (const batch of this.plan.batches) {
      const table = this.getTableOrThrow(batch.tableName);
      for (const rowSpec of batch.rows) {
        for (const col of table.columns) {
          const cellKey = `${rowSpec.rowId}::${col.propertyName}`;
          if (col.autoIncrement || this.fkEdgeByRowAndCol.has(cellKey)) {
            this.cellStates.set(cellKey, 'UNVISITED');
            this.cellCache.delete(cellKey);
          }
        }
      }
    }
    this.taintedCells.clear();

    const patchesByRowId = new Map<string, Record<string, unknown>>();
    for (const item of deferredUpdates) {
      const table = this.getTableOrThrow(item.tableName);
      const col = table.columns.find((c) => c.propertyName === item.columnName);
      if (!col) continue;
      const updatedValue = await this.resolveCellAsync(item.rowId, col);
      let patch = patchesByRowId.get(item.rowId);
      if (!patch) {
        patch = {};
        patchesByRowId.set(item.rowId, patch);
      }
      patch[col.propertyName] = updatedValue;
    }

    return patchesByRowId;
  }
}

/**
 * Phase A cell-level DAG resolver.
 * Supports 3-state lazy `row` Proxy, bidirectional `related()` / `children()`,
 * project-wide `matchers`, correlated `datasets`, `CellCycleError`,
 * Suspense-style async replay, and serial-PK `deferredUpdates`.
 */
export async function resolveGraphValues(input: ResolveGraphInput): Promise<ResolvedGraphResult> {
  const engine = new GraphResolutionEngine(input);
  return engine.resolveAll();
}
