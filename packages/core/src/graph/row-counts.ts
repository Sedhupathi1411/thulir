import type { ColumnMeta } from '../schema/types.ts';
import type { CountSpec } from '../seed/prng.ts';
import type { PlanNode, RowRef, RowSource, RowsRef } from './types.ts';

export interface DeclaredRows {
  /** Rows of this table the plan creates at least. */
  least(tableName: string): number;
  /** Rows of this table the plan creates at most; Infinity when that is not known up front. */
  most(tableName: string): number;
  /** Whether some row in the plan chooses the parent for this column itself. */
  sets(tableName: string, column: ColumnMeta): boolean;
}

/** Counts the rows the user asked for, before Thulir adds any of its own. */
export function countDeclaredRows(nodes: readonly PlanNode[]): DeclaredRows {
  const least = new Map<string, number>();
  const most = new Map<string, number>();
  const leastByRef = new Map<string, number>();
  const setColumns = new Set<string>();

  const sizeOf = (source: RowSource): number => {
    const refs = (Array.isArray(source) ? source : [source]) as readonly (RowRef | RowsRef)[];
    return refs.reduce((sum, ref) => sum + (leastByRef.get(ref.id) ?? 0), 0);
  };
  const add = (tableName: string, min: number, max: number): void => {
    least.set(tableName, (least.get(tableName) ?? 0) + min);
    most.set(tableName, (most.get(tableName) ?? 0) + max);
  };
  const markSet = (
    tableName: string,
    overrides: Readonly<Record<string, unknown>> | undefined,
    ancestors: readonly string[],
  ): void => {
    for (const key of Object.keys(overrides ?? {})) setColumns.add(`${tableName}.${key}`);
    for (const parent of ancestors) setColumns.add(`${tableName}->${parent}`);
  };

  const visit = (
    list: readonly PlanNode[],
    repeats: number,
    ancestors: readonly string[],
  ): void => {
    for (const node of list) {
      const nested = ancestors.length > 0;
      if (node.kind === 'forEach') {
        const perPass = sizeOf(node.source);
        leastByRef.set(node.itemRef.id, 1);
        const source = (Array.isArray(node.source) ? node.source[0] : node.source) as
          | RowRef
          | undefined;
        const parent = source?.tableName || node.itemRef.tableName;
        visit(node.children, repeats * perPass, [...ancestors, parent]);
      } else if (node.kind === 'connect') {
        add(node.joinTableName, 0, Number.POSITIVE_INFINITY);
        markSet(node.joinTableName, node.overrides, ancestors);
        for (const column of [node.leftFkColumn, node.rightFkColumn]) {
          if (column) setColumns.add(`${node.joinTableName}.${column}`);
        }
        setColumns.add(`${node.joinTableName}->*`);
      } else if (node.kind === 'upsertMany') {
        leastByRef.set(node.id, node.rows.length);
        add(
          node.tableName,
          node.rows.length * repeats,
          nested ? Number.POSITIVE_INFINITY : node.rows.length,
        );
        for (const row of node.rows) markSet(node.tableName, row, ancestors);
      } else {
        const { min, max } = bounds(node.kind === 'addMany' ? node.count : 1);
        const passes = node.forEachSource ? sizeOf(node.forEachSource) : 1;
        leastByRef.set(node.id, min * passes);
        add(
          node.tableName,
          min * passes * repeats,
          nested || node.forEachSource ? Number.POSITIVE_INFINITY : max,
        );
        const parents = node.forEachSource
          ? [...ancestors, (node.forEachSource as RowsRef).tableName]
          : ancestors;
        markSet(node.tableName, node.overrides, parents);
      }
    }
  };
  visit(nodes, 1, []);

  return {
    least: (tableName) => least.get(tableName) ?? 0,
    most: (tableName) => most.get(tableName) ?? 0,
    sets: (tableName, column) =>
      setColumns.has(`${tableName}.${column.propertyName}`) ||
      setColumns.has(`${tableName}.${column.name}`) ||
      setColumns.has(`${tableName}->${column.foreignKey?.targetTable}`) ||
      setColumns.has(`${tableName}->*`),
  };
}

function bounds(count: CountSpec): { readonly min: number; readonly max: number } {
  return typeof count === 'number' ? { min: count, max: count } : count;
}
