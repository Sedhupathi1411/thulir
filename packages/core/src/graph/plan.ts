import { createCheckLinker } from '../check/link-parents.ts';
import { type AnyDataset, matchDataset } from '../factory/dataset.ts';
import { type ColumnMatcher, matchColumn } from '../factory/matcher.ts';
import type { FactoryDefinition, FactoryRegistry } from '../factory/types.ts';
import { topologicalSort } from '../schema/topo.ts';
import type {
  ColumnMeta,
  CompositeForeignKeyMeta,
  SchemaMeta,
  TableMeta,
} from '../schema/types.ts';
import {
  deriveCellSeed,
  deriveConnectSeed,
  deriveCountSeed,
  type SeedValue,
} from '../seed/hash.ts';
import { type CountSpec, createPrng, resolveCount } from '../seed/prng.ts';
import { createStableKey, pickStable, type StableKey } from '../seed/stable-pick.ts';
import { linkRows, type PendingLink } from './link-rows.ts';
import { countDeclaredRows } from './row-counts.ts';
import {
  type ConnectPlanNode,
  type ExpandedPlan,
  type ExpandedRowEdge,
  type ExpandedRowSpec,
  type ExpandedTableBatch,
  type FillRemainingSpec,
  type ForEachPlanNode,
  PICK_FROM_SYMBOL,
  type PickFromRef,
  type PlanNode,
  ROW_REF_SYMBOL,
  ROWS_REF_SYMBOL,
  type RowPlanNode,
  type RowRef,
  type RowSource,
  type RowsRef,
  type UpsertManyPlanNode,
  type ValidationIssue,
} from './types.ts';

export interface PlanGraph {
  readonly rootSeed: SeedValue;
  readonly isScenario: boolean;
  readonly nodes: readonly PlanNode[];
  readonly fillRemaining?: FillRemainingSpec;
  readonly duplicateGroups?: readonly string[];
}

interface ScopedAncestor {
  readonly tableName: string;
  readonly rowId: string;
  readonly rowPath: string;
}

function isRowRef(value: unknown): value is RowRef {
  return typeof value === 'object' && value !== null && ROW_REF_SYMBOL in value;
}

function isPickFromRef(value: unknown): value is PickFromRef {
  return typeof value === 'object' && value !== null && PICK_FROM_SYMBOL in value;
}

function findColumnByPropOrSqlName(table: TableMeta, key: string): ColumnMeta | undefined {
  return table.columns.find((c) => c.propertyName === key || c.name === key);
}

function getRowSourceRefs(source: RowSource): readonly (RowRef | RowsRef)[] {
  if (Array.isArray(source)) {
    return source as readonly (RowRef | RowsRef)[];
  }
  return [source as RowsRef];
}

function getRowSourceTableName(
  source: RowSource,
  declaredRefTables?: ReadonlyMap<string, string>,
): string | undefined {
  const refs = getRowSourceRefs(source);
  for (const ref of refs) {
    const tbl = ref.tableName || declaredRefTables?.get(ref.id);
    if (tbl) return tbl;
  }
  return undefined;
}

function hasExplicitColumnOverride(
  table: TableMeta,
  overrides: Readonly<Record<string, unknown>> | undefined,
  col: ColumnMeta,
): boolean {
  if (!overrides) return false;
  if (col.propertyName in overrides || col.name in overrides) {
    return true;
  }
  // Check normalized lookup in case override key matches either form
  for (const key of Object.keys(overrides)) {
    const matched = findColumnByPropOrSqlName(table, key);
    if (matched && matched.propertyName === col.propertyName) {
      return true;
    }
  }
  return false;
}

function buildRowAnchorSegment(
  table: TableMeta,
  overrides: Readonly<Record<string, unknown>>,
  factoryMatchBy?: readonly string[],
): string | undefined {
  const candidateKeys: string[] = [];
  if (factoryMatchBy && factoryMatchBy.length > 0) {
    candidateKeys.push(...factoryMatchBy);
  }
  for (const col of table.columns) {
    if (col.unique || col.primaryKey) {
      candidateKeys.push(col.propertyName);
    }
  }

  for (const key of candidateKeys) {
    const col = findColumnByPropOrSqlName(table, key);
    if (!col) continue;
    const raw = overrides[col.propertyName] ?? overrides[col.name];
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      return `${table.name}[${col.propertyName}=${String(raw)}]`;
    }
  }
  return undefined;
}

function resolveConnectFkColumns(
  joinTable: TableMeta,
  leftTableName: string | undefined,
  rightTableName: string | undefined,
  explicitLeftCol?: string,
  explicitRightCol?: string,
): { leftCol?: ColumnMeta; rightCol?: ColumnMeta; error?: string } {
  const findFkSide = (
    sideLabel: 'left' | 'right',
    targetTable: string | undefined,
    explicitColName?: string,
  ): { col?: ColumnMeta; error?: string } => {
    if (explicitColName) {
      const col = findColumnByPropOrSqlName(joinTable, explicitColName);
      if (!col) {
        return {
          error: `connect("${joinTable.name}") ${sideLabel}Column "${explicitColName}" does not exist on table "${joinTable.name}"`,
        };
      }
      if (col.foreignKey && targetTable && col.foreignKey.targetTable !== targetTable) {
        return {
          error: `connect("${joinTable.name}") ${sideLabel}Column "${col.propertyName}" references "${col.foreignKey.targetTable}", expected "${targetTable}"`,
        };
      }
      return { col };
    }

    if (!targetTable) {
      return {
        error: `connect("${joinTable.name}") could not infer ${sideLabel} table from empty RowSource`,
      };
    }

    const matching = joinTable.columns.filter((c) => c.foreignKey?.targetTable === targetTable);
    if (matching.length === 0) {
      return {
        error: `connect("${joinTable.name}") found no foreign key referencing "${targetTable}"`,
      };
    }
    if (matching.length > 1) {
      const cols = matching.map((c) => c.propertyName).join(', ');
      return {
        error: `connect("${joinTable.name}") has multiple foreign keys referencing "${targetTable}" (${cols}). Pass ${sideLabel}Column to disambiguate.`,
      };
    }
    return { col: matching[0] };
  };

  if (
    leftTableName &&
    rightTableName &&
    leftTableName === rightTableName &&
    (!explicitLeftCol || !explicitRightCol)
  ) {
    return {
      error: `connect("${joinTable.name}") connects "${leftTableName}" to itself; pass both leftColumn and rightColumn to disambiguate.`,
    };
  }

  const leftRes = findFkSide('left', leftTableName, explicitLeftCol);
  if (leftRes.error) return { error: leftRes.error };

  const rightRes = findFkSide('right', rightTableName, explicitRightCol);
  if (rightRes.error) return { error: rightRes.error };

  if (leftRes.col && rightRes.col && leftRes.col.propertyName === rightRes.col.propertyName) {
    return {
      error: `connect("${joinTable.name}") resolved both left and right sides to the same column "${leftRes.col.propertyName}"`,
    };
  }

  return { leftCol: leftRes.col, rightCol: rightRes.col };
}

export function validatePlan(graph: PlanGraph, schema: SchemaMeta): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const activeTables = new Set<string>();

  if (graph.duplicateGroups && graph.duplicateGroups.length > 0) {
    for (const dup of graph.duplicateGroups) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_GROUP',
        message: `Duplicate group name "${dup}" in the same scope`,
      });
    }
  }

  const validateOverrides = (
    table: TableMeta,
    overrides: Readonly<Record<string, unknown>> | undefined,
    declaredRefs: ReadonlyMap<string, string>,
    ancestorTables: readonly string[],
  ): void => {
    if (overrides) {
      for (const [key, value] of Object.entries(overrides)) {
        const col = findColumnByPropOrSqlName(table, key);
        if (!col && value !== undefined) {
          issues.push({
            severity: 'error',
            code: 'UNKNOWN_COLUMN',
            message: `Table "${table.name}" has no column "${key}". Its columns: ${table.columns.map((c) => c.propertyName).join(', ')}`,
          });
        } else if (col && value === null && !col.nullable && !col.autoIncrement) {
          issues.push({
            severity: 'error',
            code: 'NULL_IN_REQUIRED_COLUMN',
            message: `"${table.name}.${col.propertyName}" is required, but the plan sets it to null`,
          });
        }
        if (isRowRef(value)) {
          const refTable = declaredRefs.get(value.id);
          if (!refTable) {
            issues.push({
              severity: 'error',
              code: 'INVALID_FK_REF',
              message: `RowRef "${value.id}" (table "${value.tableName}") referenced by "${table.name}.${key}" was not declared in scope before use`,
            });
          } else if (col?.foreignKey && col.foreignKey.targetTable !== refTable) {
            issues.push({
              severity: 'error',
              code: 'INVALID_FK_REF',
              message: `Column "${table.name}.${col.propertyName}" needs a "${col.foreignKey.targetTable}" row, but the plan gives it a row of "${refTable}"`,
            });
          }
        } else if (isPickFromRef(value)) {
          const refs = getRowSourceRefs(value.source);
          if (refs.length === 0) {
            issues.push({
              severity: 'error',
              code: 'INVALID_FK_REF',
              message: `plan.pickFrom() passed to "${table.name}.${key}" has an empty source`,
            });
          } else {
            for (const ref of refs) {
              const refTable = declaredRefs.get(ref.id);
              if (!refTable) {
                issues.push({
                  severity: 'error',
                  code: 'INVALID_FK_REF',
                  message: `plan.pickFrom() source "${ref.id}" referenced by "${table.name}.${key}" was not declared in scope before use`,
                });
              } else if (col?.foreignKey && col.foreignKey.targetTable !== refTable) {
                issues.push({
                  severity: 'error',
                  code: 'INVALID_FK_REF',
                  message: `Column "${table.name}.${col.propertyName}" needs a "${col.foreignKey.targetTable}" row, but pickFrom() gives it rows of "${refTable}"`,
                });
              }
            }
          }
        }
      }
    }

    // Check ambiguous scoped FK inheritance (2+ FKs targeting the same in-scope ancestor table, none bound)
    const checkedAncestors = new Set<string>();
    for (const ancTable of ancestorTables) {
      if (ancTable === table.name || checkedAncestors.has(ancTable)) continue;
      checkedAncestors.add(ancTable);

      const matchingFks = table.columns.filter((c) => c.foreignKey?.targetTable === ancTable);
      if (matchingFks.length > 1) {
        const anyBound = matchingFks.some((c) => hasExplicitColumnOverride(table, overrides, c));
        if (!anyBound) {
          const fkNames = matchingFks.map((c) => c.propertyName).join(', ');
          issues.push({
            severity: 'error',
            code: 'AMBIGUOUS_SCOPED_FK',
            message: `Table "${table.name}" has multiple foreign keys (${fkNames}) targeting in-scope table "${ancTable}". Explicitly bind at least one column.`,
          });
        }
      }
    }
  };

  const validateNodes = (
    nodes: readonly PlanNode[],
    declaredRefs: Map<string, string>,
    ancestorTables: readonly string[],
    scopeGroupDepth: number,
  ): void => {
    const unanchoredCohorts = new Map<string, number>();
    const closedGroupPaths = new Set<string>();
    let lastGroupKey = '';

    for (const node of nodes) {
      const relGroupKey = node.groupPath.slice(scopeGroupDepth).join('/');
      if (relGroupKey && relGroupKey !== lastGroupKey) {
        if (closedGroupPaths.has(relGroupKey)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_GROUP',
            message: `Duplicate group name "${relGroupKey}" in the same scope`,
          });
        }
        if (lastGroupKey) {
          closedGroupPaths.add(lastGroupKey);
        }
      } else if (!relGroupKey && lastGroupKey) {
        closedGroupPaths.add(lastGroupKey);
      }
      lastGroupKey = relGroupKey;

      if (node.kind === 'add' || node.kind === 'addMany' || node.kind === 'upsert') {
        const table = schema.tables.get(node.tableName);
        if (!table) {
          issues.push({
            severity: 'error',
            code: 'UNKNOWN_TABLE',
            message: `Unknown table "${node.tableName}" in plan`,
          });
          continue;
        }
        activeTables.add(table.name);

        let effectiveAncestors = ancestorTables;
        if (node.kind === 'addMany' && node.forEachSource) {
          const srcRefs = getRowSourceRefs(node.forEachSource);
          for (const ref of srcRefs) {
            if (!declaredRefs.has(ref.id)) {
              issues.push({
                severity: 'error',
                code: 'INVALID_FK_REF',
                message: `forEach source "${ref.id}" in addMany("${node.tableName}") was not declared before use`,
              });
            }
          }
          const srcTable = getRowSourceTableName(node.forEachSource, declaredRefs);
          if (srcTable) {
            effectiveAncestors = [...ancestorTables, srcTable];
          }
        }

        validateOverrides(table, node.overrides, declaredRefs, effectiveAncestors);

        if (graph.isScenario && !node.autoSynthesized) {
          const isAnchored =
            node.kind !== 'addMany' &&
            buildRowAnchorSegment(table, node.overrides ?? {}, node.factory?.matchBy) !== undefined;
          if (!isAnchored) {
            const cohortKey = `${relGroupKey}::${node.tableName}`;
            const count = (unanchoredCohorts.get(cohortKey) ?? 0) + 1;
            unanchoredCohorts.set(cohortKey, count);
            if (count === 2) {
              issues.push({
                severity: 'error',
                code: 'UNGROUPED_SIBLING_COHORTS',
                message: `Multiple unanchored sibling cohorts target "${node.tableName}" in the same scope${relGroupKey ? ` (group "${relGroupKey}")` : ''}. Wrap cohorts in plan.group('name', () => ...) for git-merge determinism.`,
              });
            }
          }
        }

        declaredRefs.set(node.id, table.name);
      } else if (node.kind === 'upsertMany') {
        const table = schema.tables.get(node.tableName);
        if (!table) {
          issues.push({
            severity: 'error',
            code: 'UNKNOWN_TABLE',
            message: `Unknown table "${node.tableName}" in upsertMany`,
          });
          continue;
        }
        activeTables.add(table.name);
        for (const row of node.rows) {
          validateOverrides(table, row, declaredRefs, ancestorTables);
        }
        declaredRefs.set(node.id, table.name);
      } else if (node.kind === 'connect') {
        const joinTable = schema.tables.get(node.joinTableName);
        if (!joinTable) {
          issues.push({
            severity: 'error',
            code: 'UNKNOWN_TABLE',
            message: `Unknown join table "${node.joinTableName}" in connect`,
          });
          continue;
        }
        activeTables.add(joinTable.name);

        const leftRefs = getRowSourceRefs(node.left);
        const rightRefs = getRowSourceRefs(node.right);
        if (leftRefs.length === 0 || rightRefs.length === 0) {
          issues.push({
            severity: 'error',
            code: 'INVALID_CONNECT',
            message: `connect("${node.joinTableName}") requires non-empty left and right RowSources`,
          });
        }

        for (const ref of [...leftRefs, ...rightRefs]) {
          if (!declaredRefs.has(ref.id)) {
            issues.push({
              severity: 'error',
              code: 'INVALID_CONNECT',
              message: `connect("${node.joinTableName}") references undeclared handle "${ref.id}"`,
            });
          }
        }

        const leftTable = getRowSourceTableName(node.left, declaredRefs);
        const rightTable = getRowSourceTableName(node.right, declaredRefs);
        const fkRes = resolveConnectFkColumns(
          joinTable,
          leftTable,
          rightTable,
          node.leftFkColumn,
          node.rightFkColumn,
        );
        if (fkRes.error) {
          issues.push({
            severity: 'error',
            code: 'INVALID_CONNECT',
            message: fkRes.error,
          });
        }

        validateOverrides(joinTable, node.overrides, declaredRefs, ancestorTables);
        declaredRefs.set(node.id, joinTable.name);
      } else if (node.kind === 'forEach') {
        const srcRefs = getRowSourceRefs(node.source);
        for (const ref of srcRefs) {
          if (!declaredRefs.has(ref.id)) {
            issues.push({
              severity: 'error',
              code: 'INVALID_FK_REF',
              message: `forEach source handle "${ref.id}" was not declared before use`,
            });
          }
        }

        const srcTable = getRowSourceTableName(node.source, declaredRefs) ?? node.itemRef.tableName;
        const childDeclared = new Map(declaredRefs);
        if (srcTable) {
          childDeclared.set(node.itemRef.id, srcTable);
        }
        const childAncestors = srcTable ? [...ancestorTables, srcTable] : ancestorTables;
        validateNodes(node.children, childDeclared, childAncestors, node.groupPath.length);
      }
    }
  };

  validateNodes(graph.nodes, new Map(), [], 0);

  if (graph.fillRemaining) {
    for (const tableName of schema.tables.keys()) {
      activeTables.add(tableName);
    }
  }

  if (activeTables.size > 0) {
    const topo = topologicalSort(schema, Array.from(activeTables));
    for (const cycle of topo.cycles) {
      issues.push({
        severity: 'warning',
        code: 'SCHEMA_CYCLE',
        message: `Non-nullable circular FK dependency detected (${cycle.join(' -> ')}). Requires DEFERRABLE constraints or ORM-level cycle handling.`,
      });
    }
  }

  return issues;
}

function collectMentionedTables(nodes: readonly PlanNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === 'add' || node.kind === 'addMany' || node.kind === 'upsert') {
      out.add(node.tableName);
    } else if (node.kind === 'upsertMany') {
      out.add(node.tableName);
    } else if (node.kind === 'connect') {
      out.add(node.joinTableName);
    } else if (node.kind === 'forEach') {
      collectMentionedTables(node.children, out);
    }
  }
}

/** Starts the ref id of parent rows that Thulir adds because the plan has none. */
export const AUTO_PARENT_PREFIX = '$auto_';

export interface SynthesizeAutoParentsOptions {
  readonly matchers?: readonly ColumnMatcher[];
  readonly datasets?: readonly AnyDataset[];
}

function findCompositeFkForColumn(
  table: TableMeta,
  col: ColumnMeta,
  targetTable?: string,
): { readonly cfk: CompositeForeignKeyMeta; readonly colIndex: number } | undefined {
  for (const cfk of table.compositeForeignKeys ?? []) {
    if (targetTable && cfk.targetTable !== targetTable) continue;
    const idx = cfk.columns.findIndex((c) => c === col.name || c === col.propertyName);
    if (idx >= 0) {
      return { cfk, colIndex: idx };
    }
  }
  return undefined;
}

function collectTopLevelTableRefs(nodes: readonly PlanNode[]): Map<string, (RowRef | RowsRef)[]> {
  const refsByTable = new Map<string, (RowRef | RowsRef)[]>();
  const push = (tableName: string, ref: RowRef | RowsRef): void => {
    const list = refsByTable.get(tableName) ?? [];
    list.push(ref);
    refsByTable.set(tableName, list);
  };

  for (const node of nodes) {
    if (node.kind === 'add' || node.kind === 'upsert') {
      push(node.tableName, { [ROW_REF_SYMBOL]: true, id: node.id, tableName: node.tableName });
    } else if (node.kind === 'addMany' && !node.forEachSource) {
      push(node.tableName, { [ROWS_REF_SYMBOL]: true, id: node.id, tableName: node.tableName });
    } else if (node.kind === 'upsertMany') {
      push(node.tableName, { [ROWS_REF_SYMBOL]: true, id: node.id, tableName: node.tableName });
    }
  }
  return refsByTable;
}

function findJoinTableFkPair(
  table: TableMeta,
  availableRefsByTable: ReadonlyMap<string, readonly (RowRef | RowsRef)[]>,
):
  | {
      readonly leftCol: ColumnMeta;
      readonly rightCol: ColumnMeta;
      readonly leftTarget: string;
      readonly rightTarget: string;
    }
  | undefined {
  const candidatePairs: (readonly string[])[] = [];
  if (table.compositePrimaryKey && table.compositePrimaryKey.length === 2) {
    candidatePairs.push(table.compositePrimaryKey);
  }
  for (const uk of table.compositeUniqueKeys ?? []) {
    if (uk.length === 2) {
      candidatePairs.push(uk);
    }
  }

  for (const pair of candidatePairs) {
    const [aName, bName] = pair;
    if (!aName || !bName) continue;
    const leftCol = findColumnByPropOrSqlName(table, aName);
    const rightCol = findColumnByPropOrSqlName(table, bName);
    if (!leftCol?.foreignKey || !rightCol?.foreignKey) continue;
    const leftTarget = leftCol.foreignKey.targetTable;
    const rightTarget = rightCol.foreignKey.targetTable;
    if (leftTarget === table.name || rightTarget === table.name) continue;
    if (
      (availableRefsByTable.get(leftTarget)?.length ?? 0) > 0 &&
      (availableRefsByTable.get(rightTarget)?.length ?? 0) > 0
    ) {
      return { leftCol, rightCol, leftTarget, rightTarget };
    }
  }

  return undefined;
}

/**
 * A required foreign key only works with a real parent row. A generated default such as
 * `defaultRandom()` or `$defaultFn()` can never match one; a fixed default may point at a row that
 * already exists, so that is left alone.
 */
function needsParentRow(col: ColumnMeta): boolean {
  return !col.nullable && col.defaultValue === undefined;
}

/** The other table this column points at, on its own or as part of a composite foreign key. */
function findParentTable(table: TableMeta, col: ColumnMeta): string | undefined {
  const target =
    col.foreignKey?.targetTable ??
    table.compositeForeignKeys?.find(
      (cfk) => cfk.columns.includes(col.name) || cfk.columns.includes(col.propertyName),
    )?.targetTable;
  return target === table.name ? undefined : target;
}

function countPossibleValues(col: ColumnMeta): number {
  if (col.dataType.kind === 'enum') return Math.max(1, col.dataType.variants.length);
  if (col.dataType.kind === 'boolean') return 2;
  return Number.POSITIVE_INFINITY;
}

export function synthesizeAutoParents(
  graph: PlanGraph,
  schema: SchemaMeta,
  factories: FactoryRegistry,
  options?: SynthesizeAutoParentsOptions,
): PlanGraph {
  const workingNodes: PlanNode[] = [...graph.nodes];
  const mentionedTables = new Set<string>();
  collectMentionedTables(workingNodes, mentionedTables);

  // 1. Apply opt-in fillRemaining for any unmentioned schema tables first,
  //    wiring child FKs across already-available top-level / fillRemaining parents
  //    instead of spawning extra `$auto_*` orphan rows.
  if (graph.fillRemaining) {
    const availableRefsByTable = collectTopLevelTableRefs(workingNodes);
    const missing = Array.from(schema.tables.keys()).filter((t) => !mentionedTables.has(t));
    if (missing.length > 0) {
      const { order } = topologicalSort(schema, missing);
      for (const tableName of order) {
        mentionedTables.add(tableName);
        const table = schema.tables.get(tableName);
        const fillOverrides: Record<string, unknown> = {};
        const boundCols = new Set<string>();

        if (table) {
          // Wire required composite FKs first (bind first column to pickFrom; companions follow same row)
          for (const cfk of table.compositeForeignKeys ?? []) {
            if (cfk.targetTable === tableName) continue;
            const parentRefs = availableRefsByTable.get(cfk.targetTable);
            if (!parentRefs || parentRefs.length === 0) continue;
            const cfkCols = cfk.columns
              .map((name) => findColumnByPropOrSqlName(table, name))
              .filter((c): c is ColumnMeta => c !== undefined);
            if (cfkCols.length !== cfk.columns.length) continue;
            const allRequired = cfkCols.every(needsParentRow);
            const anyBound = cfkCols.some((c) => boundCols.has(c.propertyName));
            if (!allRequired || anyBound) continue;
            const leadCol = cfkCols[0];
            if (leadCol) {
              fillOverrides[leadCol.propertyName] = {
                [PICK_FROM_SYMBOL]: true,
                source: { [ROWS_REF_SYMBOL]: true, id: '', tableName: cfk.targetTable },
                auto: true,
              };
              for (const c of cfkCols) boundCols.add(c.propertyName);
            }
          }

          // Wire single-column FKs (required + non-unique nullable) to available parent rows
          const tableFactory = factories.get(tableName);
          const compositeUniqueOrPkCols = new Set<string>();
          for (const c of table.compositePrimaryKey ?? []) compositeUniqueOrPkCols.add(c);
          for (const uk of table.compositeUniqueKeys ?? []) {
            for (const c of uk) compositeUniqueOrPkCols.add(c);
          }
          for (const col of table.columns) {
            if (boundCols.has(col.propertyName)) continue;
            if (!col.foreignKey || col.defaultValue !== undefined) continue;
            if (col.foreignKey.targetTable === tableName) continue;
            if (col.nullable) {
              if (col.unique) continue;
              if (
                tableFactory &&
                (col.propertyName in tableFactory.columns || col.name in tableFactory.columns)
              ) {
                continue;
              }
            }
            const parentRefs = availableRefsByTable.get(col.foreignKey.targetTable);
            if (!parentRefs || parentRefs.length === 0) continue;
            const inCompositeUnique =
              compositeUniqueOrPkCols.has(col.name) ||
              compositeUniqueOrPkCols.has(col.propertyName);
            fillOverrides[col.propertyName] = {
              [PICK_FROM_SYMBOL]: true,
              source: {
                [ROWS_REF_SYMBOL]: true,
                id: '',
                tableName: col.foreignKey.targetTable,
              },
              auto: true,
              ...(col.nullable && !table.checks?.some((c) => c.includes(col.name))
                ? { optional: true }
                : {}),
              ...(col.unique || inCompositeUnique ? { distinct: true } : {}),
            };
            boundCols.add(col.propertyName);
          }
        }

        const fillId = `$fill_${tableName}`;
        const joinPair = table ? findJoinTableFkPair(table, availableRefsByTable) : undefined;

        if (table && joinPair) {
          // Start from the side that belongs to the other one: a message decides its chat
          const rightBelongsToLeft = schema.tables
            .get(joinPair.rightTarget)
            ?.columns.some((c) => c.foreignKey?.targetTable === joinPair.leftTarget);
          const { leftCol, rightCol, leftTarget, rightTarget } = rightBelongsToLeft
            ? {
                leftCol: joinPair.rightCol,
                rightCol: joinPair.leftCol,
                leftTarget: joinPair.rightTarget,
                rightTarget: joinPair.leftTarget,
              }
            : joinPair;
          const leftRefs = availableRefsByTable.get(leftTarget) ?? [];
          const rightRefs = availableRefsByTable.get(rightTarget) ?? [];

          // Remove the join pair columns from fillOverrides since `connect` binds them distinctly
          delete fillOverrides[leftCol.propertyName];
          delete fillOverrides[rightCol.propertyName];

          const leftSource: RowSource = [...leftRefs];
          const rightSource: RowSource = [...rightRefs];
          const firstLeft = leftRefs[0];
          const isSingleLeftRow =
            leftRefs.length === 1 && firstLeft !== undefined && ROW_REF_SYMBOL in firstLeft;
          const isSelfJoin = leftTarget === rightTarget;

          workingNodes.push({
            id: fillId,
            kind: 'connect',
            joinTableName: tableName,
            factory: factories.get(tableName),
            left: leftSource,
            right: rightSource,
            perLeft: isSingleLeftRow ? (isSelfJoin ? 0 : graph.fillRemaining.count) : 1,
            leftFkColumn: leftCol.name,
            rightFkColumn: rightCol.name,
            groupPath: ['$fillRemaining'],
            overrides: Object.keys(fillOverrides).length > 0 ? fillOverrides : undefined,
            autoSynthesized: true,
          });
        } else {
          // If a table has a singleton unique/PK column (e.g. CHECK (id = 1) or 1-variant enum)
          // or a unique single-column FK bound to explicit single RowRefs, cap count accordingly.
          let fillCount: CountSpec = graph.fillRemaining.count;
          if (table) {
            let maxUniqueCap: number | undefined;
            for (const col of table.columns) {
              if (!col.unique) continue;
              if (
                (col.dataType.kind === 'integer' || col.dataType.kind === 'decimal') &&
                col.dataType.min !== undefined &&
                col.dataType.min === col.dataType.max
              ) {
                maxUniqueCap = 1;
              } else if (col.dataType.kind === 'enum' && col.dataType.variants.length > 0) {
                maxUniqueCap =
                  maxUniqueCap === undefined
                    ? col.dataType.variants.length
                    : Math.min(maxUniqueCap, col.dataType.variants.length);
              }
              if (col.foreignKey) {
                const parentRefs = availableRefsByTable.get(col.foreignKey.targetTable);
                if (parentRefs?.every((r) => ROW_REF_SYMBOL in r)) {
                  maxUniqueCap =
                    maxUniqueCap === undefined
                      ? parentRefs.length
                      : Math.min(maxUniqueCap, parentRefs.length);
                }
              }
            }
            if (maxUniqueCap !== undefined) {
              const requested =
                typeof fillCount === 'number' ? fillCount : Math.max(fillCount.min, fillCount.max);
              if (requested > maxUniqueCap) {
                fillCount = maxUniqueCap;
              }
            }
          }
          workingNodes.push({
            id: fillId,
            kind: 'addMany',
            tableName,
            factory: factories.get(tableName),
            count: fillCount,
            groupPath: ['$fillRemaining'],
            overrides: Object.keys(fillOverrides).length > 0 ? fillOverrides : undefined,
            autoSynthesized: true,
          });
        }
        const list = availableRefsByTable.get(tableName) ?? [];
        list.push({ [ROWS_REF_SYMBOL]: true, id: fillId, tableName });
        availableRefsByTable.set(tableName, list);
      }
    }
  }

  const linksForChecks = createCheckLinker(schema);

  // 2. Synthesize minimal deduplicated parent chains for missing required FKs
  const autoParentNodes = new Map<string, RowPlanNode>();
  const autoParentOrder: string[] = [];
  const visitingAuto = new Set<string>();

  const getMaxCount = (count: CountSpec): number => (typeof count === 'number' ? count : count.max);

  const declared = countDeclaredRows(workingNodes);

  // How many different parents each one-per-parent column needs over the whole plan
  const distinctParentsNeeded = new Map<string, number>();

  const makeAutoLink = (
    targetTable: string,
    options: { distinct?: boolean; avoidSameRowTarget?: boolean } = {},
  ): Record<string | symbol, unknown> => ({
    [PICK_FROM_SYMBOL]: true,
    source: { [ROWS_REF_SYMBOL]: true, id: '', tableName: targetTable },
    auto: true,
    ...options,
  });

  /** Links to the rows the plan already has, and creates one only when there is none. */
  const linkToAnyParent = (targetTable: string): Record<string | symbol, unknown> => {
    if (declared.least(targetTable) === 0) ensureAutoParentNode(targetTable, 1);
    return makeAutoLink(targetTable);
  };

  const pickOneParentEach = (
    tableName: string,
    column: ColumnMeta,
    targetTable: string,
    rows: number,
  ): Record<string | symbol, unknown> => {
    const key = `${tableName}.${column.propertyName}`;
    const needed = (distinctParentsNeeded.get(key) ?? 0) + rows;
    distinctParentsNeeded.set(key, needed);
    // Rows that set this column themselves may use up any of the declared parents
    const existing = declared.sets(tableName, column) ? 0 : declared.least(targetTable);
    if (needed > existing) ensureAutoParentNode(targetTable, needed - existing);
    return makeAutoLink(targetTable, { distinct: true });
  };

  const ensureAutoParentNode = (tableName: string, minCount = 1): RowPlanNode => {
    const table = schema.tables.get(tableName);
    const existing = autoParentNodes.get(tableName);
    if (existing) {
      const added = minCount - getMaxCount(existing.count);
      if (added <= 0) return existing;
      const upgraded: RowPlanNode = { ...existing, kind: 'addMany', count: minCount };
      autoParentNodes.set(tableName, upgraded);
      if (!table || !upgraded.overrides) return upgraded;

      // One-per-parent columns need more parents too. Only columns that already have a parent:
      // a table added now would come after this one.
      const overrides: Record<string, unknown> = { ...upgraded.overrides };
      const oneEach = findCompositeUniqueFkColumns(table, undefined, minCount);
      for (const col of table.columns) {
        if (!(col.propertyName in overrides) || !(col.unique || oneEach.has(col.propertyName)))
          continue;
        const target = findParentTable(table, col);
        if (target) overrides[col.propertyName] = pickOneParentEach(tableName, col, target, added);
      }
      const scaled = { ...upgraded, overrides };
      autoParentNodes.set(tableName, scaled);
      return scaled;
    }

    const id = `${AUTO_PARENT_PREFIX}${tableName}`;
    const base = {
      id,
      kind: minCount > 1 ? ('addMany' as const) : ('add' as const),
      tableName,
      factory: factories.get(tableName),
      count: minCount,
      groupPath: ['$autoParent'],
      autoSynthesized: true,
    };
    if (visitingAuto.has(tableName)) return base;

    visitingAuto.add(tableName);
    const overrides: Record<string, unknown> = {};
    const boundCols = new Set<string>();

    if (table) {
      const oneEach = findCompositeUniqueFkColumns(table, undefined, Math.max(2, minCount));
      const linkParent = (col: ColumnMeta, target: string, mustDiffer: boolean): void => {
        if (mustDiffer) {
          const pick = pickOneParentEach(tableName, col, target, minCount);
          if (minCount > 1) {
            overrides[col.propertyName] = pick;
            return;
          }
        }
        overrides[col.propertyName] = linkToAnyParent(target);
      };

      for (const cfk of table.compositeForeignKeys ?? []) {
        if (cfk.targetTable === tableName || !schema.tables.has(cfk.targetTable)) continue;
        const cfkCols = cfk.columns
          .map((name) => findColumnByPropOrSqlName(table, name))
          .filter((c): c is ColumnMeta => c !== undefined);
        if (cfkCols.length !== cfk.columns.length) continue;
        if (!cfkCols.every(needsParentRow)) continue;
        const leadCol = cfkCols[0];
        if (leadCol && !boundCols.has(leadCol.propertyName)) {
          const mustDiffer = cfkCols.some((c) => c.unique || oneEach.has(c.propertyName));
          linkParent(leadCol, cfk.targetTable, mustDiffer);
          for (const c of cfkCols) boundCols.add(c.propertyName);
        }
      }

      const requiredByChecks = linksForChecks(table, {}, (col) => {
        const target = col.foreignKey?.targetTable;
        return target !== undefined && !visitingAuto.has(target);
      });
      for (const col of table.columns) {
        if (boundCols.has(col.propertyName)) continue;
        const target = col.foreignKey?.targetTable;
        if (!target || target === tableName || !schema.tables.has(target)) continue;
        if (!needsParentRow(col) && !requiredByChecks.has(col.name)) continue;
        linkParent(col, target, col.unique || oneEach.has(col.propertyName));
        boundCols.add(col.propertyName);
      }
    }

    const node: RowPlanNode = {
      ...base,
      overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
    };
    autoParentNodes.set(tableName, node);
    autoParentOrder.push(tableName);
    visitingAuto.delete(tableName);
    return node;
  };

  const canInheritFromAncestors = (
    table: TableMeta,
    col: ColumnMeta,
    ancestorTables: readonly string[],
  ): boolean => {
    if (!col.foreignKey) return false;
    const target = col.foreignKey.targetTable;
    if (!ancestorTables.includes(target)) return false;
    // Only unambiguously inheritable if this is the sole FK to `target`
    const fksToTarget = table.columns.filter((c) => c.foreignKey?.targetTable === target);
    return fksToTarget.length === 1;
  };

  const isColumnGeneratedByRule = (
    table: TableMeta,
    col: ColumnMeta,
    nodeFactory: FactoryDefinition | undefined,
  ): boolean => {
    const factory = nodeFactory ?? factories.get(table.name);
    if (factory) {
      if (col.propertyName in factory.columns || col.name in factory.columns) return true;
      for (const traitName of factory.activeTraits) {
        const traitRules = factory.traits[traitName];
        if (traitRules && (col.propertyName in traitRules || col.name in traitRules)) {
          return true;
        }
      }
    }
    if (options?.matchers && matchColumn(table, col, options.matchers)) return true;
    if (options?.datasets && matchDataset(table, col, options.datasets)) return true;
    return false;
  };

  /**
   * Foreign keys that need a different parent on each row, because the other columns of a composite
   * key cannot tell `count` rows apart: `(item, section, layout)`, or `(user, provider)` when
   * `provider` only has three values.
   */
  const findCompositeUniqueFkColumns = (
    table: TableMeta,
    overrides: Readonly<Record<string, unknown>> | undefined,
    count: number,
    ancestorTables: readonly string[] = [],
  ): Set<string> => {
    const distinctLeadCols = new Set<string>();
    const keys = [...(table.compositeUniqueKeys ?? []), ...(table.expressionUniqueKeys ?? [])];
    if (table.compositePrimaryKey) keys.push(table.compositePrimaryKey);
    for (const key of keys) {
      const cols = key.map((name) => findColumnByPropOrSqlName(table, name));
      let combinations = 1;
      for (const col of cols) {
        if (!col || hasExplicitColumnOverride(table, overrides, col)) {
          combinations = Number.POSITIVE_INFINITY; // The caller decides how these rows differ
        } else if (!findParentTable(table, col)) {
          combinations *= countPossibleValues(col);
        }
      }
      if (combinations >= count) continue;
      const parentCols = cols.filter(
        (c): c is ColumnMeta => c !== undefined && findParentTable(table, c) !== undefined,
      );
      // Enough pairs of declared parents to give every row its own
      const pairs = parentCols.reduce(
        (n, c) => n * declared.least(findParentTable(table, c) as string),
        1,
      );
      if (parentCols.length > 1 && pairs >= Math.max(count, declared.most(table.name))) continue;
      const lead =
        parentCols.find((c) => !ancestorTables.includes(findParentTable(table, c) as string)) ??
        parentCols[0];
      if (lead) distinctLeadCols.add(lead.propertyName);
    }
    return distinctLeadCols;
  };

  const patchOverrides = (
    table: TableMeta,
    overrides: Readonly<Record<string, unknown>> | undefined,
    ancestorTables: readonly string[],
    nodeFactory?: FactoryDefinition,
    batchMaxCount = 1,
  ): Readonly<Record<string, unknown>> | undefined => {
    let patched: Record<string, unknown> | undefined;
    const boundCompositeCols = new Set<string>();
    const distinctPairLeads =
      batchMaxCount > 1
        ? findCompositeUniqueFkColumns(table, overrides, batchMaxCount, ancestorTables)
        : new Set<string>();

    // Handle composite foreign keys first so companion columns share a single parent row
    for (const cfk of table.compositeForeignKeys ?? []) {
      if (cfk.targetTable === table.name || !schema.tables.has(cfk.targetTable)) continue;
      const cfkCols = cfk.columns
        .map((name) => findColumnByPropOrSqlName(table, name))
        .filter((c): c is ColumnMeta => c !== undefined);
      if (cfkCols.length !== cfk.columns.length) continue;

      const anyExplicit = cfkCols.some((c) => hasExplicitColumnOverride(table, overrides, c));
      if (anyExplicit || ancestorTables.includes(cfk.targetTable)) {
        for (const c of cfkCols) boundCompositeCols.add(c.propertyName);
        continue;
      }

      if (!cfkCols.every(needsParentRow)) continue;
      const leadCol = cfkCols[0];
      if (!leadCol) continue;

      if (!patched) {
        patched = { ...(overrides ?? {}) };
      }
      const mustDiffer =
        batchMaxCount > 1 && cfkCols.some((c) => c.unique || distinctPairLeads.has(c.propertyName));
      patched[leadCol.propertyName] = mustDiffer
        ? pickOneParentEach(table.name, leadCol, cfk.targetTable, batchMaxCount)
        : linkToAnyParent(cfk.targetTable);
      for (const c of cfkCols) boundCompositeCols.add(c.propertyName);
    }

    // Track how many required FKs on this table point to the same target (e.g. self-join user_blocks)
    const unboundFkCountByTarget = new Map<string, number>();
    for (const col of table.columns) {
      if (boundCompositeCols.has(col.propertyName)) continue;
      if (!col.foreignKey || !needsParentRow(col)) continue;
      if (col.foreignKey.targetTable === table.name) continue;
      if (!schema.tables.has(col.foreignKey.targetTable)) continue;
      if (hasExplicitColumnOverride(table, overrides, col)) continue;
      if (canInheritFromAncestors(table, col, ancestorTables)) continue;
      unboundFkCountByTarget.set(
        col.foreignKey.targetTable,
        (unboundFkCountByTarget.get(col.foreignKey.targetTable) ?? 0) + 1,
      );
    }

    const requiredByChecks = linksForChecks(
      table,
      overrides ?? {},
      () => true,
      (col) => canInheritFromAncestors(table, col, ancestorTables),
    );

    const seenSameTargetFk = new Set<string>();

    for (const col of table.columns) {
      if (boundCompositeCols.has(col.propertyName)) continue;
      if (!col.foreignKey || !(needsParentRow(col) || requiredByChecks.has(col.name))) continue;
      if (col.foreignKey.targetTable === table.name) continue;
      if (!schema.tables.has(col.foreignKey.targetTable)) continue;
      if (hasExplicitColumnOverride(table, overrides, col)) continue;
      if (canInheritFromAncestors(table, col, ancestorTables)) continue;
      // If the reference table is already seeded in the plan AND a dataset/factory/matcher
      // generates this FK value (e.g. orgGeoDataset -> organizations.countryCode), let it run!
      if (
        mentionedTables.has(col.foreignKey.targetTable) &&
        isColumnGeneratedByRule(table, col, nodeFactory)
      ) {
        continue;
      }

      if (!patched) {
        patched = { ...(overrides ?? {}) };
      }
      const target = col.foreignKey.targetTable;
      const isSecondFkToSameTarget = seenSameTargetFk.has(target);
      seenSameTargetFk.add(target);
      const hasMultipleFksToSameTarget = (unboundFkCountByTarget.get(target) ?? 0) > 1;

      if (batchMaxCount > 1 && (col.unique || distinctPairLeads.has(col.propertyName))) {
        patched[col.propertyName] = pickOneParentEach(table.name, col, target, batchMaxCount);
      } else if (hasMultipleFksToSameTarget) {
        // Two unbound FKs to the same target table (e.g. blockerId & blockedId -> users):
        // ensure >= 2 parent rows and avoid picking the same row on the second FK.
        const existing = declared.least(target);
        if (existing === 0) ensureAutoParentNode(target, Math.max(batchMaxCount, 2));
        else if (existing === 1) ensureAutoParentNode(target, 1);
        patched[col.propertyName] = makeAutoLink(
          target,
          isSecondFkToSameTarget ? { avoidSameRowTarget: true } : {},
        );
      } else {
        patched[col.propertyName] = linkToAnyParent(target);
      }
    }

    return patched ?? overrides;
  };

  const transformNodes = (
    nodes: readonly PlanNode[],
    ancestorTables: readonly string[],
  ): PlanNode[] => {
    return nodes.map((node) => {
      if (node.kind === 'add' || node.kind === 'addMany' || node.kind === 'upsert') {
        const table = schema.tables.get(node.tableName);
        if (!table) return node;
        let effectiveAncestors = ancestorTables;
        if (node.kind === 'addMany' && node.forEachSource) {
          const srcTable = getRowSourceTableName(node.forEachSource);
          if (srcTable) {
            effectiveAncestors = [...ancestorTables, srcTable];
          }
        }
        const batchMax = node.kind === 'addMany' ? getMaxCount(node.count) : 1;
        const nextOverrides = patchOverrides(
          table,
          node.overrides,
          effectiveAncestors,
          node.factory,
          batchMax,
        );
        return nextOverrides === node.overrides ? node : { ...node, overrides: nextOverrides };
      }

      if (node.kind === 'upsertMany') {
        const table = schema.tables.get(node.tableName);
        if (!table) return node;
        let changed = false;
        const nextRows = node.rows.map((row) => {
          const next = patchOverrides(table, row, ancestorTables, node.factory);
          if (next !== row) changed = true;
          return next ?? row;
        });
        return changed ? { ...node, rows: nextRows } : node;
      }

      if (node.kind === 'forEach') {
        const srcTable = getRowSourceTableName(node.source) ?? node.itemRef.tableName;
        const childAncestors = srcTable ? [...ancestorTables, srcTable] : ancestorTables;
        const nextChildren = transformNodes(node.children, childAncestors);
        return { ...node, children: nextChildren };
      }

      return node;
    });
  };

  const transformed = transformNodes(workingNodes, []);
  const synthesizedPrefix = autoParentOrder
    .map((t) => autoParentNodes.get(t))
    .filter((n): n is RowPlanNode => n !== undefined);

  return {
    ...graph,
    nodes: [...synthesizedPrefix, ...transformed],
  };
}

export function expandPlan(
  graph: PlanGraph,
  schema: SchemaMeta,
  factories: FactoryRegistry,
): ExpandedPlan {
  const rowsById = new Map<string, ExpandedRowSpec>();
  const globalRowIdsByRefId = new Map<string, string[]>();
  const rowsByTable = new Map<string, ExpandedRowSpec[]>();
  const unanchoredCallCounter = new Map<string, number>();
  const existingJoinPairs = new Set<string>();
  const usedUniqueFkTargets = new Map<string, Set<string>>();
  const markParentUsed = (columnKey: string, rowId: string): void => {
    let used = usedUniqueFkTargets.get(columnKey);
    if (!used) {
      used = new Set<string>();
      usedUniqueFkTargets.set(columnKey, used);
    }
    used.add(rowId);
  };

  let rowSeq = 0;
  const nextRowId = (tableName: string): string => `${tableName}:${rowSeq++}`;

  const recordJoinPairKeys = (tableName: string, edges: readonly ExpandedRowEdge[]): void => {
    if (edges.length < 2) return;
    for (let i = 0; i < edges.length; i++) {
      for (let j = i + 1; j < edges.length; j++) {
        const a = edges[i];
        const b = edges[j];
        if (!a || !b) continue;
        existingJoinPairs.add(
          `${tableName}::${a.fkColumn}=${a.targetRowId}::${b.fkColumn}=${b.targetRowId}`,
        );
        existingJoinPairs.add(
          `${tableName}::${b.fkColumn}=${b.targetRowId}::${a.fkColumn}=${a.targetRowId}`,
        );
      }
    }
  };

  const pushRow = (spec: ExpandedRowSpec): void => {
    rowsById.set(spec.rowId, spec);
    let refList = globalRowIdsByRefId.get(spec.refId);
    if (!refList) {
      refList = [];
      globalRowIdsByRefId.set(spec.refId, refList);
    }
    refList.push(spec.rowId);

    let tableList = rowsByTable.get(spec.tableName);
    if (!tableList) {
      tableList = [];
      rowsByTable.set(spec.tableName, tableList);
    }
    tableList.push(spec);

    recordJoinPairKeys(spec.tableName, spec.edges);
  };

  const resolveRefRowIds = (
    refId: string,
    scopeRowIds: ReadonlyMap<string, readonly string[]>,
  ): readonly string[] | undefined => {
    return scopeRowIds.get(refId) ?? globalRowIdsByRefId.get(refId);
  };

  const resolveSourceRowIds = (
    source: RowSource,
    scopeRowIds: ReadonlyMap<string, readonly string[]>,
  ): readonly string[] => {
    const result: string[] = [];
    for (const ref of getRowSourceRefs(source)) {
      const ids = resolveRefRowIds(ref.id, scopeRowIds);
      if (!ids) {
        throw new Error(
          `Handle "${ref.id}" (table "${ref.tableName}") was not declared before use`,
        );
      }
      result.push(...ids);
    }
    return result;
  };

  const stableKeys = new Map<string, StableKey>();
  /** Identifies a row by its path, so picks survive rows being added around it. */
  const stableKeyOf = (rowId: string): StableKey => {
    let key = stableKeys.get(rowId);
    if (!key) {
      key = createStableKey(rowsById.get(rowId)?.rowPath ?? rowId);
      stableKeys.set(rowId, key);
    }
    return key;
  };

  // Links left open until every row is known
  const pendingLinks = new Map<string, readonly PendingLink[]>();
  const edgesByRowId = new Map<string, ExpandedRowEdge[]>();

  const buildRowEdgesAndOverrides = (
    table: TableMeta,
    overrides: Readonly<Record<string, unknown>>,
    rowPath: string,
    tableSalt: SeedValue | undefined,
    scopeRowIds: ReadonlyMap<string, readonly string[]>,
    ancestors: readonly ScopedAncestor[],
    extraEdges?: readonly ExpandedRowEdge[],
  ): {
    edges: ExpandedRowEdge[];
    cleanedOverrides: Record<string, unknown>;
    links: PendingLink[];
  } => {
    const links: PendingLink[] = [];
    const edges: ExpandedRowEdge[] = extraEdges ? [...extraEdges] : [];
    const boundFkProps = new Set<string>(edges.map((e) => e.fkColumn));
    const cleanedOverrides: Record<string, unknown> = {};

    const bindCompositeCompanions = (
      col: ColumnMeta | undefined,
      targetTable: string,
      targetRowId: string,
    ): void => {
      if (!col) return;
      const found = findCompositeFkForColumn(table, col, targetTable);
      if (!found) return;
      for (let i = 0; i < found.cfk.columns.length; i++) {
        const companionName = found.cfk.columns[i];
        const targetColName = found.cfk.targetColumns[i];
        if (!companionName || !targetColName) continue;
        const companionCol = findColumnByPropOrSqlName(table, companionName);
        const companionProp = companionCol?.propertyName ?? companionName;
        if (boundFkProps.has(companionProp)) continue;
        // Skip if explicitly overridden in overrides
        if (companionCol && hasExplicitColumnOverride(table, overrides, companionCol)) continue;
        edges.push({
          fkColumn: companionProp,
          targetTable: found.cfk.targetTable,
          targetColumn: targetColName,
          targetRowId,
        });
        boundFkProps.add(companionProp);
      }
    };

    for (const [key, value] of Object.entries(overrides)) {
      const col = findColumnByPropOrSqlName(table, key);
      const colProp = col?.propertyName ?? key;

      if (isRowRef(value)) {
        const targetIds = resolveRefRowIds(value.id, scopeRowIds);
        const targetRowId = targetIds?.[0];
        if (!targetRowId) {
          throw new Error(
            `RowRef "${value.id}" (table "${value.tableName}") referenced by "${table.name}.${key}" was not declared before use`,
          );
        }
        const compositeMatch = col
          ? findCompositeFkForColumn(table, col, value.tableName)
          : undefined;
        const resolvedTargetTable =
          compositeMatch?.cfk.targetTable ?? col?.foreignKey?.targetTable ?? value.tableName;
        const resolvedTargetCol = compositeMatch
          ? compositeMatch.cfk.targetColumns[compositeMatch.colIndex]
          : col?.foreignKey?.targetColumn;
        edges.push({
          fkColumn: colProp,
          targetTable: resolvedTargetTable,
          ...(resolvedTargetCol ? { targetColumn: resolvedTargetCol } : {}),
          targetRowId,
        });
        boundFkProps.add(colProp);
        bindCompositeCompanions(col, resolvedTargetTable, targetRowId);
        markParentUsed(`${table.name}.${colProp}`, targetRowId);
      } else if (isPickFromRef(value) && value.auto && col) {
        links.push({
          column: col,
          targetTable: getRowSourceTableName(value.source) as string,
          distinct: Boolean(col.unique || value.distinct),
          optional: value.optional === true,
          seed: deriveCellSeed({
            rootSeed: graph.rootSeed,
            rowPath,
            table: table.name,
            column: col.name,
            tableSalt,
          }),
        });
        boundFkProps.add(colProp);
      } else if (isPickFromRef(value)) {
        const candidates = resolveSourceRowIds(value.source, scopeRowIds);
        if (candidates.length === 0) {
          throw new Error(
            `plan.pickFrom() source for "${table.name}.${colProp}" resolved to 0 rows`,
          );
        }
        const pickSeed = deriveCellSeed({
          rootSeed: graph.rootSeed,
          rowPath,
          table: table.name,
          column: col?.name ?? key,
          tableSalt,
        });

        let pool: readonly string[] = candidates;
        const requireDistinct = Boolean(col?.unique || value.distinct);
        const uniqueKey = `${table.name}.${colProp}`;
        if (requireDistinct) {
          const used = usedUniqueFkTargets.get(uniqueKey);
          if (used && used.size > 0) {
            const unused = pool.filter((id) => !used.has(id));
            if (unused.length > 0) pool = unused;
          }
        }
        if (value.avoidSameRowTarget) {
          const targetTableForCol = col?.foreignKey?.targetTable;
          const sameRowTargets = new Set(
            edges
              .filter((e) => !targetTableForCol || e.targetTable === targetTableForCol)
              .map((e) => e.targetRowId),
          );
          if (sameRowTargets.size > 0) {
            const nonSelf = pool.filter((id) => !sameRowTargets.has(id));
            if (nonSelf.length > 0) pool = nonSelf;
          }
        }

        const targetRowId = pickStable(pool, 1, pickSeed, stableKeyOf)[0] as string;
        if (requireDistinct) {
          markParentUsed(uniqueKey, targetRowId);
        }
        const targetSpec = rowsById.get(targetRowId);
        const pickedTable = targetSpec?.tableName ?? '';
        const compositeMatch = col ? findCompositeFkForColumn(table, col, pickedTable) : undefined;
        const resolvedTargetTable =
          compositeMatch?.cfk.targetTable ?? col?.foreignKey?.targetTable ?? pickedTable;
        const resolvedTargetCol = compositeMatch
          ? compositeMatch.cfk.targetColumns[compositeMatch.colIndex]
          : col?.foreignKey?.targetColumn;
        edges.push({
          fkColumn: colProp,
          targetTable: resolvedTargetTable,
          ...(resolvedTargetCol ? { targetColumn: resolvedTargetCol } : {}),
          targetRowId,
        });
        boundFkProps.add(colProp);
        bindCompositeCompanions(col, resolvedTargetTable, targetRowId);
      } else {
        cleanedOverrides[key] = value;
        boundFkProps.add(colProp);
      }
    }

    // Scoped FK inheritance from innermost to outermost ancestor
    const handledAncestorTables = new Set<string>();
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const anc = ancestors[i];
      if (!anc || anc.tableName === table.name || handledAncestorTables.has(anc.tableName)) {
        continue;
      }
      handledAncestorTables.add(anc.tableName);

      // Inherit composite foreign keys targeting this ancestor as a coherent tuple
      const matchingCompositeFks = (table.compositeForeignKeys ?? []).filter(
        (cfk) => cfk.targetTable === anc.tableName,
      );
      if (matchingCompositeFks.length === 1 && matchingCompositeFks[0]) {
        const cfk = matchingCompositeFks[0];
        for (let cIdx = 0; cIdx < cfk.columns.length; cIdx++) {
          const colName = cfk.columns[cIdx];
          const targetColName = cfk.targetColumns[cIdx];
          if (!colName || !targetColName) continue;
          const colMeta = findColumnByPropOrSqlName(table, colName);
          const colProp = colMeta?.propertyName ?? colName;
          if (!boundFkProps.has(colProp)) {
            edges.push({
              fkColumn: colProp,
              targetTable: anc.tableName,
              targetColumn: targetColName,
              targetRowId: anc.rowId,
            });
            boundFkProps.add(colProp);
          }
        }
      }

      const matchingFks = table.columns.filter((c) => c.foreignKey?.targetTable === anc.tableName);
      if (matchingFks.length === 1) {
        const fkCol = matchingFks[0] as ColumnMeta;
        if (!boundFkProps.has(fkCol.propertyName)) {
          edges.push({
            fkColumn: fkCol.propertyName,
            targetTable: anc.tableName,
            targetRowId: anc.rowId,
          });
          boundFkProps.add(fkCol.propertyName);
        }
      } else if (matchingFks.length > 1) {
        const anyBound = matchingFks.some((c) => boundFkProps.has(c.propertyName));
        if (!anyBound) {
          const fkNames = matchingFks.map((c) => c.propertyName).join(', ');
          throw new Error(
            `Ambiguous scoped FK on "${table.name}": multiple columns (${fkNames}) reference in-scope table "${anc.tableName}". Explicitly bind the intended column.`,
          );
        }
      }
    }

    return { edges, cleanedOverrides, links };
  };

  const expandRowNode = (
    node: RowPlanNode,
    scopeRowIds: Map<string, readonly string[]>,
    ancestors: readonly ScopedAncestor[],
    parentPathPrefix: string,
    scopeGroupDepth: number,
  ): void => {
    const table = schema.tables.get(node.tableName);
    if (!table) {
      throw new Error(`Unknown table "${node.tableName}" in plan`);
    }

    const factory = node.factory ?? factories.get(node.tableName);
    const relGroupSegments = node.groupPath.slice(scopeGroupDepth);
    const relGroupPrefix = relGroupSegments.length > 0 ? `${relGroupSegments.join('/')}/` : '';
    const basePrefix = `${parentPathPrefix}${relGroupPrefix}`;
    const countSeed = deriveCountSeed({
      rootSeed: graph.rootSeed,
      parentPath: basePrefix || '$root',
      childTable: node.tableName,
      group: node.groupPath.join('/') || undefined,
    });
    const count = node.kind === 'addMany' ? resolveCount(node.count, countSeed) : 1;
    const overrides = node.overrides ?? {};

    const anchor =
      count === 1 ? buildRowAnchorSegment(table, overrides, factory?.matchBy) : undefined;
    const scopeKey = `${basePrefix}${node.tableName}`;
    const cohortOffset = anchor ? 0 : (unanchoredCallCounter.get(scopeKey) ?? 0);
    if (!anchor) {
      unanchoredCallCounter.set(scopeKey, cohortOffset + count);
    }

    const createdIds: string[] = [];
    for (let i = 0; i < count; i++) {
      const rowPath = anchor
        ? `${basePrefix}${anchor}`
        : `${basePrefix}${node.tableName}/#${cohortOffset + i}`;

      const { edges, cleanedOverrides, links } = buildRowEdgesAndOverrides(
        table,
        overrides,
        rowPath,
        factory?.seed,
        scopeRowIds,
        ancestors,
      );

      const rowId = nextRowId(node.tableName);
      createdIds.push(rowId);
      edgesByRowId.set(rowId, edges);
      if (links.length > 0) pendingLinks.set(rowId, links);
      pushRow({
        rowId,
        refId: node.id,
        tableName: node.tableName,
        rowPath,
        index: i,
        kind: node.kind,
        factory,
        overrides: cleanedOverrides,
        edges,
        upsertTargetColumns: node.upsertTargetColumns,
        upsertProvidedColumns: node.upsertProvidedColumns,
      });
    }

    scopeRowIds.set(node.id, createdIds);
  };

  const expandUpsertManyNode = (
    node: UpsertManyPlanNode,
    scopeRowIds: Map<string, readonly string[]>,
    ancestors: readonly ScopedAncestor[],
    parentPathPrefix: string,
    scopeGroupDepth: number,
  ): void => {
    const table = schema.tables.get(node.tableName);
    if (!table) {
      throw new Error(`Unknown table "${node.tableName}" in plan`);
    }

    const factory = node.factory ?? factories.get(node.tableName);
    const relGroupSegments = node.groupPath.slice(scopeGroupDepth);
    const relGroupPrefix = relGroupSegments.length > 0 ? `${relGroupSegments.join('/')}/` : '';
    const basePrefix = `${parentPathPrefix}${relGroupPrefix}`;

    const createdIds: string[] = [];
    for (let i = 0; i < node.rows.length; i++) {
      const rowValues = node.rows[i] ?? {};
      const anchor = buildRowAnchorSegment(table, rowValues, node.upsertTargetColumns);
      const rowPath = anchor ? `${basePrefix}${anchor}` : `${basePrefix}${node.tableName}/#${i}`;
      const { edges, cleanedOverrides, links } = buildRowEdgesAndOverrides(
        table,
        rowValues,
        rowPath,
        factory?.seed,
        scopeRowIds,
        ancestors,
      );

      const rowId = nextRowId(node.tableName);
      createdIds.push(rowId);
      edgesByRowId.set(rowId, edges);
      if (links.length > 0) pendingLinks.set(rowId, links);
      pushRow({
        rowId,
        refId: node.id,
        tableName: node.tableName,
        rowPath,
        index: i,
        kind: 'upsertMany',
        factory,
        overrides: cleanedOverrides,
        edges,
        upsertTargetColumns: node.upsertTargetColumns,
        upsertProvidedColumns: node.upsertProvidedColumns?.[i],
      });
    }

    scopeRowIds.set(node.id, createdIds);
  };

  const expandConnectNode = (
    node: ConnectPlanNode,
    scopeRowIds: Map<string, readonly string[]>,
    ancestors: readonly ScopedAncestor[],
    parentPathPrefix: string,
    scopeGroupDepth: number,
  ): void => {
    const joinTable = schema.tables.get(node.joinTableName);
    if (!joinTable) {
      throw new Error(`Unknown join table "${node.joinTableName}" in connect`);
    }

    const leftRowIds = resolveSourceRowIds(node.left, scopeRowIds);
    const rightRowIds = resolveSourceRowIds(node.right, scopeRowIds);
    if (leftRowIds.length === 0 || rightRowIds.length === 0) {
      scopeRowIds.set(node.id, []);
      return;
    }

    const firstLeftSpec = rowsById.get(leftRowIds[0] as string);
    const firstRightSpec = rowsById.get(rightRowIds[0] as string);
    const leftTableName = firstLeftSpec?.tableName ?? getRowSourceTableName(node.left);
    const rightTableName = firstRightSpec?.tableName ?? getRowSourceTableName(node.right);

    const fkRes = resolveConnectFkColumns(
      joinTable,
      leftTableName,
      rightTableName,
      node.leftFkColumn,
      node.rightFkColumn,
    );
    if (fkRes.error || !fkRes.leftCol || !fkRes.rightCol) {
      throw new Error(fkRes.error ?? `Invalid connect("${joinTable.name}") configuration`);
    }

    const leftFkCol = fkRes.leftCol;
    const rightFkCol = fkRes.rightCol;
    const factory = node.factory ?? factories.get(joinTable.name);
    const relGroupSegments = node.groupPath.slice(scopeGroupDepth);
    const relGroupPrefix = relGroupSegments.length > 0 ? `${relGroupSegments.join('/')}/` : '';
    const basePrefix = `${parentPathPrefix}${relGroupPrefix}`;
    const overrides = node.overrides ?? {};

    const createdIds: string[] = [];

    for (const leftRowId of leftRowIds) {
      const leftSpec = rowsById.get(leftRowId);
      if (!leftSpec) continue;

      const connectSeed = deriveConnectSeed({
        rootSeed: graph.rootSeed,
        leftRowPath: leftSpec.rowPath,
        joinTable: joinTable.name,
        group: node.groupPath.join('/') || undefined,
      });
      const prng = createPrng(connectSeed);
      const desiredCount =
        typeof node.perLeft === 'number'
          ? node.perLeft
          : prng.int(node.perLeft.min, node.perLeft.max);

      const eligibleRights = rightRowIds.filter((rightRowId) => {
        if (leftTableName === rightTableName && rightRowId === leftRowId) {
          return false;
        }
        const pairKey = `${joinTable.name}::${leftFkCol.propertyName}=${leftRowId}::${rightFkCol.propertyName}=${rightRowId}`;
        return !existingJoinPairs.has(pairKey);
      });

      const pickedRights = pickStable(eligibleRights, desiredCount, connectSeed, stableKeyOf);

      for (let j = 0; j < pickedRights.length; j++) {
        const rightRowId = pickedRights[j] as string;
        const rightSpec = rowsById.get(rightRowId);
        if (!rightSpec) continue;

        const rowPath = `${basePrefix}${leftSpec.rowPath}/${joinTable.name}${node.autoSynthesized ? `/#${j}` : `[${rightSpec.rowPath}]`}`;
        const pairEdges: ExpandedRowEdge[] = [
          {
            fkColumn: leftFkCol.propertyName,
            targetTable: leftFkCol.foreignKey?.targetTable ?? leftSpec.tableName,
            targetRowId: leftRowId,
          },
          {
            fkColumn: rightFkCol.propertyName,
            targetTable: rightFkCol.foreignKey?.targetTable ?? rightSpec.tableName,
            targetRowId: rightRowId,
          },
        ];

        const { edges, cleanedOverrides, links } = buildRowEdgesAndOverrides(
          joinTable,
          overrides,
          rowPath,
          factory?.seed,
          scopeRowIds,
          ancestors,
          node.autoSynthesized ? pairEdges.slice(0, 1) : pairEdges,
        );
        if (node.autoSynthesized) {
          links.push({
            column: rightFkCol,
            targetTable: rightSpec.tableName,
            distinct: rightFkCol.unique,
            seed: connectSeed,
          });
        }

        const rowId = nextRowId(joinTable.name);
        createdIds.push(rowId);
        edgesByRowId.set(rowId, edges);
        if (links.length > 0) pendingLinks.set(rowId, links);
        pushRow({
          rowId,
          refId: node.id,
          tableName: joinTable.name,
          rowPath,
          index: j,
          kind: 'connect',
          factory,
          overrides: cleanedOverrides,
          edges,
        });
      }
    }

    scopeRowIds.set(node.id, createdIds);
  };

  const expandForEachNode = (
    node: ForEachPlanNode,
    scopeRowIds: Map<string, readonly string[]>,
    ancestors: readonly ScopedAncestor[],
  ): void => {
    const sourceRowIds = resolveSourceRowIds(node.source, scopeRowIds);

    for (const sourceRowId of sourceRowIds) {
      const sourceSpec = rowsById.get(sourceRowId);
      if (!sourceSpec) continue;

      const childScope = new Map(scopeRowIds);
      childScope.set(node.itemRef.id, [sourceRowId]);

      const childAncestors: ScopedAncestor[] = [
        ...ancestors,
        {
          tableName: sourceSpec.tableName,
          rowId: sourceRowId,
          rowPath: sourceSpec.rowPath,
        },
      ];

      expandNodes(
        node.children,
        childScope,
        childAncestors,
        `${sourceSpec.rowPath}/`,
        node.groupPath.length,
      );
    }
  };

  const expandNodes = (
    nodes: readonly PlanNode[],
    scopeRowIds: Map<string, readonly string[]>,
    ancestors: readonly ScopedAncestor[],
    parentPathPrefix: string,
    scopeGroupDepth: number,
  ): void => {
    for (const node of nodes) {
      if (node.kind === 'add' || node.kind === 'upsert') {
        expandRowNode(node, scopeRowIds, ancestors, parentPathPrefix, scopeGroupDepth);
      } else if (node.kind === 'addMany') {
        if (node.forEachSource) {
          const sourceRowIds = resolveSourceRowIds(node.forEachSource, scopeRowIds);
          const allIterationIds: string[] = [];
          for (const sourceRowId of sourceRowIds) {
            const sourceSpec = rowsById.get(sourceRowId);
            if (!sourceSpec) continue;
            const childScope = new Map(scopeRowIds);
            const childAncestors: ScopedAncestor[] = [
              ...ancestors,
              {
                tableName: sourceSpec.tableName,
                rowId: sourceRowId,
                rowPath: sourceSpec.rowPath,
              },
            ];
            expandRowNode(
              node,
              childScope,
              childAncestors,
              `${sourceSpec.rowPath}/`,
              node.groupPath.length,
            );
            allIterationIds.push(...(childScope.get(node.id) ?? []));
          }
          scopeRowIds.set(node.id, allIterationIds);
        } else {
          expandRowNode(node, scopeRowIds, ancestors, parentPathPrefix, scopeGroupDepth);
        }
      } else if (node.kind === 'upsertMany') {
        expandUpsertManyNode(node, scopeRowIds, ancestors, parentPathPrefix, scopeGroupDepth);
      } else if (node.kind === 'connect') {
        expandConnectNode(node, scopeRowIds, ancestors, parentPathPrefix, scopeGroupDepth);
      } else if (node.kind === 'forEach') {
        expandForEachNode(node, scopeRowIds, ancestors);
      }
    }
  };

  expandNodes(graph.nodes, new Map(), [], '', 0);

  const activeTableNames = Array.from(rowsByTable.keys());
  const topo =
    activeTableNames.length > 0
      ? topologicalSort(schema, activeTableNames)
      : { order: [] as readonly string[], deferredFkEdges: [] };

  if (pendingLinks.size > 0) {
    linkRows({
      schema,
      tableOrder: topo.order,
      rowsByTable,
      rowsById,
      pending: pendingLinks,
      edgesOf: (rowId) => edgesByRowId.get(rowId) as ExpandedRowEdge[],
      usedParents: usedUniqueFkTargets,
      stableKeyOf,
      createParent: (tableName, givenEdges, rowPath) => {
        const table = schema.tables.get(tableName) as TableMeta;
        const edges = [...givenEdges];
        const bound = new Set(edges.map((e) => e.fkColumn));
        const factory = factories.get(tableName);
        const links: PendingLink[] = [];
        for (const column of table.columns) {
          const targetTable = findParentTable(table, column);
          if (!targetTable || bound.has(column.propertyName) || !needsParentRow(column)) continue;
          const composite = findCompositeFkForColumn(table, column, targetTable);
          for (const name of composite?.cfk.columns ?? [column.name]) {
            bound.add(findColumnByPropOrSqlName(table, name)?.propertyName ?? name);
          }
          const seed = deriveCellSeed({
            rootSeed: graph.rootSeed,
            rowPath,
            table: tableName,
            column: column.name,
            tableSalt: factory?.seed,
          });
          links.push({ column, targetTable, seed, distinct: column.unique });
        }
        const rowId = nextRowId(tableName);
        edgesByRowId.set(rowId, edges);
        if (links.length > 0) pendingLinks.set(rowId, links);
        pushRow({
          rowId,
          refId: `$auto_${tableName}`,
          tableName,
          rowPath,
          index: rowsByTable.get(tableName)?.length ?? 0,
          kind: 'add',
          factory,
          overrides: {},
          edges,
        });
        return rowId;
      },
    });
  }

  const batches: ExpandedTableBatch[] = topo.order.map((tableName) => ({
    tableName,
    rows: rowsByTable.get(tableName) ?? [],
  }));

  return {
    batches,
    rowsById,
    rowIdsByRefId: globalRowIdsByRefId,
    deferredFkEdges: topo.deferredFkEdges,
  };
}
