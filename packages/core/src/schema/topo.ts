import type { SchemaMeta } from './types.ts';

export interface SelfReferenceEdge {
  readonly table: string;
  readonly column: string;
  readonly nullable: boolean;
}

export interface DeferredFkEdge {
  readonly table: string;
  readonly column: string;
  readonly propertyName: string;
  readonly targetTable: string;
  readonly nullable: boolean;
}

export interface TopoSortOptions {
  /**
   * When true, throws `SchemaCycleError` on non-nullable FK cycles instead of
   * breaking them deterministically and reporting them in `cycles`.
   */
  readonly strictCycles?: boolean;
}

export interface TopoSortResult {
  /** Tables ordered so every parent table precedes its children (with cycles broken deterministically). */
  readonly order: readonly string[];
  /** Tables grouped by topological depth level (0 = roots with no parents). */
  readonly levels: readonly (readonly string[])[];
  /** Self-referencing FKs encountered on tables in the schema. */
  readonly selfReferences: readonly SelfReferenceEdge[];
  /**
   * FK edges deferred to break self-references or multi-table cycles.
   * Nullable edges are inserted as `null` and patched via `updateBatch`;
   * non-nullable cycle edges rely on pre-resolved deterministic PKs inside `runAtomic`.
   */
  readonly deferredFkEdges: readonly DeferredFkEdge[];
  /** Non-nullable FK cycles broken deterministically (empty for acyclic & nullable-cycle schemas). */
  readonly cycles: readonly (readonly string[])[];
}

export class SchemaCycleError extends Error {
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super(`Cyclic non-nullable foreign key dependency detected: ${cycle.join(' -> ')}`);
    this.name = 'SchemaCycleError';
    this.cycle = cycle;
  }
}

interface DirectedFkEdge {
  readonly child: string;
  readonly parent: string;
  readonly column: string;
  readonly propertyName: string;
  readonly nullable: boolean;
  /** A NOT NULL column of a composite key that another, nullable column can switch off. */
  readonly required?: boolean;
}

function findCyclePath(
  nodes: readonly string[],
  activeEdges: readonly DirectedFkEdge[],
): readonly string[] {
  const nodeSet = new Set(nodes);
  const parentsByChild = new Map<string, string[]>();
  for (const node of nodes) {
    parentsByChild.set(node, []);
  }
  for (const edge of activeEdges) {
    if (!nodeSet.has(edge.child) || !nodeSet.has(edge.parent)) continue;
    const list = parentsByChild.get(edge.child);
    if (list && !list.includes(edge.parent)) {
      list.push(edge.parent);
    }
  }
  for (const list of parentsByChild.values()) {
    list.sort();
  }

  const visited = new Set<string>();
  const stack: string[] = [];
  const inStack = new Set<string>();

  const dfs = (node: string): readonly string[] | undefined => {
    visited.add(node);
    inStack.add(node);
    stack.push(node);

    for (const dep of parentsByChild.get(node) ?? []) {
      if (inStack.has(dep)) {
        const start = stack.indexOf(dep);
        return [...stack.slice(start), dep];
      }
      if (!visited.has(dep)) {
        const found = dfs(dep);
        if (found) return found;
      }
    }

    stack.pop();
    inStack.delete(node);
    return undefined;
  };

  for (const node of [...nodes].sort()) {
    if (!visited.has(node)) {
      const found = dfs(node);
      if (found) return found;
    }
  }

  return nodes;
}

function isInCheck(schema: SchemaMeta, edge: DirectedFkEdge): boolean {
  const checks = schema.tables.get(edge.child)?.checks ?? [];
  return checks.some((check) => check.split(/\W+/).includes(edge.column));
}

export function topologicalSort(
  schema: SchemaMeta,
  tableNames?: readonly string[],
  options?: TopoSortOptions,
): TopoSortResult {
  const strictCycles = options?.strictCycles ?? false;
  const selectedNames = tableNames
    ? Array.from(new Set(tableNames))
    : Array.from(schema.tables.keys());

  const selectedSet = new Set<string>(selectedNames);
  for (const name of selectedNames) {
    if (!schema.tables.has(name)) {
      throw new Error(`Unknown table in topologicalSort: "${name}"`);
    }
  }

  const selfReferences: SelfReferenceEdge[] = [];
  const deferredFkEdges: DeferredFkEdge[] = [];
  const cycles: (readonly string[])[] = [];
  const activeEdges: DirectedFkEdge[] = [];

  for (const name of selectedNames) {
    const table = schema.tables.get(name);
    if (!table) continue;

    for (const col of table.columns) {
      if (!col.foreignKey) continue;
      const target = col.foreignKey.targetTable;
      if (target === name) {
        selfReferences.push({ table: name, column: col.name, nullable: col.nullable });
        if (!col.nullable && !col.hasDefault) {
          if (strictCycles) {
            throw new SchemaCycleError([name, name]);
          }
          cycles.push([name, name]);
        }
        deferredFkEdges.push({
          table: name,
          column: col.name,
          propertyName: col.propertyName,
          targetTable: target,
          nullable: col.nullable,
        });
        continue;
      }
      if (selectedSet.has(target)) {
        activeEdges.push({
          child: name,
          parent: target,
          column: col.name,
          propertyName: col.propertyName,
          nullable: col.nullable,
        });
      }
    }

    for (const cfk of table.compositeForeignKeys ?? []) {
      const anyNullable = cfk.columns.some((colName) => {
        const col = table.columns.find((c) => c.name === colName || c.propertyName === colName);
        return col?.nullable ?? false;
      });
      if (cfk.targetTable === name) {
        for (const colName of cfk.columns) {
          const col = table.columns.find((c) => c.name === colName || c.propertyName === colName);
          selfReferences.push({ table: name, column: colName, nullable: anyNullable });
          // One null column switches the whole key off, so never null the NOT NULL ones
          if (anyNullable && !col?.nullable) continue;
          deferredFkEdges.push({
            table: name,
            column: col?.name ?? colName,
            propertyName: col?.propertyName ?? colName,
            targetTable: name,
            nullable: anyNullable,
          });
        }
        if (!anyNullable) {
          if (strictCycles) {
            throw new SchemaCycleError([name, name]);
          }
          cycles.push([name, name]);
        }
        continue;
      }
      if (selectedSet.has(cfk.targetTable)) {
        for (const colName of cfk.columns) {
          const col = table.columns.find((c) => c.name === colName || c.propertyName === colName);
          activeEdges.push({
            child: name,
            parent: cfk.targetTable,
            column: col?.name ?? colName,
            propertyName: col?.propertyName ?? colName,
            nullable: anyNullable,
            required: !col?.nullable,
          });
        }
      }
    }
  }

  const remaining = new Set<string>(selectedNames);
  const removedEdges = new Set<DirectedFkEdge>();
  const order: string[] = [];
  const levels: string[][] = [];

  const getCurrentActiveEdges = (): DirectedFkEdge[] =>
    activeEdges.filter(
      (e) => !removedEdges.has(e) && remaining.has(e.child) && remaining.has(e.parent),
    );

  const computeInDegrees = (edges: readonly DirectedFkEdge[]): Map<string, number> => {
    const deg = new Map<string, number>();
    const parentsSeen = new Map<string, Set<string>>();
    for (const name of remaining) {
      deg.set(name, 0);
      parentsSeen.set(name, new Set());
    }
    for (const edge of edges) {
      const seen = parentsSeen.get(edge.child);
      if (seen && !seen.has(edge.parent)) {
        seen.add(edge.parent);
        deg.set(edge.child, (deg.get(edge.child) ?? 0) + 1);
      }
    }
    return deg;
  };

  while (remaining.size > 0) {
    const currentEdges = getCurrentActiveEdges();
    const inDegree = computeInDegrees(currentEdges);

    const ready = Array.from(remaining)
      .filter((name) => (inDegree.get(name) ?? 0) === 0)
      .sort();

    if (ready.length > 0) {
      levels.push(ready);
      order.push(...ready);
      for (const name of ready) {
        remaining.delete(name);
      }
      continue;
    }

    // Cycle detected among remaining tables!
    // 1. Prefer breaking a nullable FK edge so standard ORM insert + updateBatch handles it cleanly.
    const nullableCandidates = currentEdges
      .filter((e) => e.nullable)
      .sort(
        (a, b) =>
          // The column stays null until both rows exist, which a CHECK on it may forbid
          Number(isInCheck(schema, a)) - Number(isInCheck(schema, b)) ||
          a.child.localeCompare(b.child) ||
          a.column.localeCompare(b.column) ||
          a.parent.localeCompare(b.parent),
      );

    if (nullableCandidates.length > 0) {
      const chosen = nullableCandidates[0] as DirectedFkEdge;
      // Defer all nullable edges from chosen.child -> chosen.parent (handles multi-col FKs cleanly)
      for (const edge of nullableCandidates) {
        if (edge.child === chosen.child && edge.parent === chosen.parent) {
          removedEdges.add(edge);
          if (edge.required) continue;
          deferredFkEdges.push({
            table: edge.child,
            column: edge.column,
            propertyName: edge.propertyName,
            targetTable: edge.parent,
            nullable: true,
          });
        }
      }
      continue;
    }

    // 2. Pure non-nullable cycle remains.
    const cyclePath = findCyclePath(Array.from(remaining), currentEdges);
    if (strictCycles) {
      throw new SchemaCycleError(cyclePath);
    }
    cycles.push(cyclePath);

    // Deterministically break incoming edges for the lexicographically first minimum-inDegree node in the cycle
    const cycleNodeSet = new Set(cyclePath);
    const chosenNode = Array.from(cycleNodeSet).sort(
      (a, b) => (inDegree.get(a) ?? 0) - (inDegree.get(b) ?? 0) || a.localeCompare(b),
    )[0] as string;

    for (const edge of currentEdges) {
      if (edge.child === chosenNode) {
        removedEdges.add(edge);
        deferredFkEdges.push({
          table: edge.child,
          column: edge.column,
          propertyName: edge.propertyName,
          targetTable: edge.parent,
          nullable: false,
        });
      }
    }
  }

  return { order, levels, selfReferences, deferredFkEdges, cycles };
}
