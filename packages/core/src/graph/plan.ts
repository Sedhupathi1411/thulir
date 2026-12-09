import type { FactoryRegistry } from '../factory/types.ts';
import { topologicalSort } from '../schema/topo.ts';
import type { SchemaMeta, TableMeta } from '../schema/types.ts';
import { deriveCountSeed, type SeedValue } from '../seed/hash.ts';
import { resolveCount } from '../seed/prng.ts';
import {
  type ExpandedPlan,
  type ExpandedRowEdge,
  type ExpandedRowSpec,
  type ExpandedTableBatch,
  type FillRemainingSpec,
  type PlanNode,
  ROW_REF_SYMBOL,
  type RowRef,
  type ValidationIssue,
} from './types.ts';

export interface PlanGraph {
  readonly rootSeed: SeedValue;
  readonly isScenario: boolean;
  readonly nodes: readonly PlanNode[];
  readonly fillRemaining?: FillRemainingSpec;
}

function isRowRef(value: unknown): value is RowRef {
  return typeof value === 'object' && value !== null && ROW_REF_SYMBOL in value;
}

function findColumnByPropOrSqlName(table: TableMeta, key: string) {
  return table.columns.find((c) => c.propertyName === key || c.name === key);
}

export function validatePlan(graph: PlanGraph, schema: SchemaMeta): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const node of graph.nodes) {
    if (node.kind === 'add' || node.kind === 'addMany' || node.kind === 'upsert') {
      if (!schema.tables.has(node.tableName)) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_TABLE',
          message: `Unknown table "${node.tableName}" in plan`,
        });
      }
    } else if (node.kind === 'upsertMany') {
      if (!schema.tables.has(node.tableName)) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_TABLE',
          message: `Unknown table "${node.tableName}" in upsertMany`,
        });
      }
    } else if (node.kind === 'connect') {
      if (!schema.tables.has(node.joinTableName)) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_TABLE',
          message: `Unknown join table "${node.joinTableName}" in connect`,
        });
      }
    }
  }

  return issues;
}

export function synthesizeAutoParents(
  graph: PlanGraph,
  _schema: SchemaMeta,
  _factories: FactoryRegistry,
): PlanGraph {
  // Full auto-parent chain synthesis is implemented in Phase 3.
  return graph;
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

function extractEdgesFromOverrides(
  table: TableMeta,
  overrides: Readonly<Record<string, unknown>>,
  rowIdsByRefId: ReadonlyMap<string, readonly string[]>,
): { edges: ExpandedRowEdge[]; cleanedOverrides: Record<string, unknown> } {
  const edges: ExpandedRowEdge[] = [];
  const cleanedOverrides: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(overrides)) {
    if (isRowRef(value)) {
      const col = findColumnByPropOrSqlName(table, key);
      const targetRowIds = rowIdsByRefId.get(value.id);
      const targetRowId = targetRowIds?.[0];
      if (!targetRowId) {
        throw new Error(
          `RowRef "${value.id}" (table "${value.tableName}") referenced by "${table.name}.${key}" was not declared before use`,
        );
      }
      edges.push({
        fkColumn: col?.propertyName ?? key,
        targetTable: col?.foreignKey?.targetTable ?? value.tableName,
        targetRowId,
      });
    } else {
      cleanedOverrides[key] = value;
    }
  }

  return { edges, cleanedOverrides };
}

export function expandPlan(
  graph: PlanGraph,
  schema: SchemaMeta,
  factories: FactoryRegistry,
): ExpandedPlan {
  const rowsById = new Map<string, ExpandedRowSpec>();
  const rowIdsByRefId = new Map<string, string[]>();
  const rowsByTable = new Map<string, ExpandedRowSpec[]>();
  const unanchoredCallCounter = new Map<string, number>();

  let rowSeq = 0;
  const nextRowId = (tableName: string): string => `${tableName}:${rowSeq++}`;

  const pushRow = (spec: ExpandedRowSpec): void => {
    rowsById.set(spec.rowId, spec);
    let refList = rowIdsByRefId.get(spec.refId);
    if (!refList) {
      refList = [];
      rowIdsByRefId.set(spec.refId, refList);
    }
    refList.push(spec.rowId);

    let tableList = rowsByTable.get(spec.tableName);
    if (!tableList) {
      tableList = [];
      rowsByTable.set(spec.tableName, tableList);
    }
    tableList.push(spec);
  };

  for (const node of graph.nodes) {
    if (node.kind === 'add' || node.kind === 'addMany' || node.kind === 'upsert') {
      const table = schema.tables.get(node.tableName);
      if (!table) {
        throw new Error(`Unknown table "${node.tableName}" in plan`);
      }

      const factory = node.factory ?? factories.get(node.tableName);
      const groupPrefix = node.groupPath.length > 0 ? `${node.groupPath.join('/')}/` : '';
      const countSeed = deriveCountSeed({
        rootSeed: graph.rootSeed,
        parentPath: groupPrefix || '$root',
        childTable: node.tableName,
        group: node.groupPath.join('/') || undefined,
      });
      const count = node.kind === 'addMany' ? resolveCount(node.count, countSeed) : 1;
      const overrides = node.overrides ?? {};

      // Track sequential cohort index for unanchored sibling calls (test plans & multiple adds)
      const anchor =
        count === 1 ? buildRowAnchorSegment(table, overrides, factory?.matchBy) : undefined;
      const scopeKey = `${groupPrefix}${node.tableName}`;
      const cohortOffset = anchor ? 0 : (unanchoredCallCounter.get(scopeKey) ?? 0);
      if (!anchor) {
        unanchoredCallCounter.set(scopeKey, cohortOffset + count);
      }

      const { edges, cleanedOverrides } = extractEdgesFromOverrides(
        table,
        overrides,
        rowIdsByRefId,
      );

      for (let i = 0; i < count; i++) {
        const rowPath = anchor
          ? `${groupPrefix}${anchor}`
          : `${groupPrefix}${node.tableName}/#${cohortOffset + i}`;

        pushRow({
          rowId: nextRowId(node.tableName),
          refId: node.id,
          tableName: node.tableName,
          rowPath,
          index: i,
          kind: node.kind,
          factory,
          overrides: cleanedOverrides,
          edges,
          upsertTargetColumns: node.upsertTargetColumns,
        });
      }
    } else if (node.kind === 'upsertMany') {
      const table = schema.tables.get(node.tableName);
      if (!table) {
        throw new Error(`Unknown table "${node.tableName}" in plan`);
      }

      const factory = node.factory ?? factories.get(node.tableName);
      const groupPrefix = node.groupPath.length > 0 ? `${node.groupPath.join('/')}/` : '';

      for (let i = 0; i < node.rows.length; i++) {
        const rowValues = node.rows[i] ?? {};
        const anchor = buildRowAnchorSegment(table, rowValues, node.upsertTargetColumns);
        const rowPath = anchor
          ? `${groupPrefix}${anchor}`
          : `${groupPrefix}${node.tableName}/#${i}`;
        const { edges, cleanedOverrides } = extractEdgesFromOverrides(
          table,
          rowValues,
          rowIdsByRefId,
        );

        pushRow({
          rowId: nextRowId(node.tableName),
          refId: node.id,
          tableName: node.tableName,
          rowPath,
          index: i,
          kind: 'upsertMany',
          factory,
          overrides: cleanedOverrides,
          edges,
          upsertTargetColumns: node.upsertTargetColumns,
        });
      }
    } else {
      throw new Error(
        `Plan node kind "${node.kind}" is not implemented yet (scheduled for Phase 3)`,
      );
    }
  }

  const activeTableNames = Array.from(rowsByTable.keys());
  const { order } =
    activeTableNames.length > 0
      ? topologicalSort(schema, activeTableNames)
      : { order: [] as readonly string[] };

  const batches: ExpandedTableBatch[] = order.map((tableName) => ({
    tableName,
    rows: rowsByTable.get(tableName) ?? [],
  }));

  return {
    batches,
    rowsById,
    rowIdsByRefId,
  };
}
