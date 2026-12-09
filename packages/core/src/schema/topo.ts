import type { SchemaMeta } from './types.ts';

export interface SelfReferenceEdge {
  readonly table: string;
  readonly column: string;
  readonly nullable: boolean;
}

export interface TopoSortResult {
  /** Tables ordered so every parent table precedes its children. */
  readonly order: readonly string[];
  /** Tables grouped by topological depth level (0 = roots with no parents). */
  readonly levels: readonly (readonly string[])[];
  /** Nullable self-referencing FKs deferred safely during ordering. */
  readonly selfReferences: readonly SelfReferenceEdge[];
}

export class SchemaCycleError extends Error {
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super(`Cyclic non-nullable foreign key dependency detected: ${cycle.join(' -> ')}`);
    this.name = 'SchemaCycleError';
    this.cycle = cycle;
  }
}

function findCyclePath(
  nodes: readonly string[],
  childrenByParent: ReadonlyMap<string, ReadonlySet<string>>,
): readonly string[] {
  // Build child -> parents adjacency so cycle prints in dependency direction (A -> B -> A)
  const parentsByChild = new Map<string, string[]>();
  for (const node of nodes) {
    parentsByChild.set(node, []);
  }
  for (const [parent, children] of childrenByParent) {
    if (!parentsByChild.has(parent)) continue;
    for (const child of children) {
      if (parentsByChild.has(child)) {
        parentsByChild.get(child)?.push(parent);
      }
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

export function topologicalSort(
  schema: SchemaMeta,
  tableNames?: readonly string[],
): TopoSortResult {
  const selectedNames = tableNames
    ? Array.from(new Set(tableNames))
    : Array.from(schema.tables.keys());

  const selectedSet = new Set<string>(selectedNames);
  for (const name of selectedNames) {
    if (!schema.tables.has(name)) {
      throw new Error(`Unknown table in topologicalSort: "${name}"`);
    }
  }

  const inDegree = new Map<string, number>();
  const childrenByParent = new Map<string, Set<string>>();
  const selfReferences: SelfReferenceEdge[] = [];

  for (const name of selectedNames) {
    inDegree.set(name, 0);
    childrenByParent.set(name, new Set());
  }

  const addDependency = (parent: string, child: string): void => {
    if (!selectedSet.has(parent) || !selectedSet.has(child)) return;
    const children = childrenByParent.get(parent);
    if (!children || children.has(child)) return;
    children.add(child);
    inDegree.set(child, (inDegree.get(child) ?? 0) + 1);
  };

  for (const name of selectedNames) {
    const table = schema.tables.get(name);
    if (!table) continue;

    for (const col of table.columns) {
      if (!col.foreignKey) continue;
      const target = col.foreignKey.targetTable;
      if (target === name) {
        selfReferences.push({ table: name, column: col.name, nullable: col.nullable });
        if (!col.nullable && !col.hasDefault) {
          throw new SchemaCycleError([name, name]);
        }
        continue;
      }
      addDependency(target, name);
    }

    for (const cfk of table.compositeForeignKeys ?? []) {
      if (cfk.targetTable === name) {
        const anyNullable = cfk.columns.some((colName) => {
          const col = table.columns.find((c) => c.name === colName || c.propertyName === colName);
          return col?.nullable ?? false;
        });
        for (const colName of cfk.columns) {
          selfReferences.push({ table: name, column: colName, nullable: anyNullable });
        }
        if (!anyNullable) {
          throw new SchemaCycleError([name, name]);
        }
        continue;
      }
      addDependency(cfk.targetTable, name);
    }
  }

  let currentLevel = selectedNames.filter((name) => (inDegree.get(name) ?? 0) === 0).sort();

  const order: string[] = [];
  const levels: string[][] = [];

  while (currentLevel.length > 0) {
    levels.push(currentLevel);
    order.push(...currentLevel);

    const nextLevel: string[] = [];
    for (const parent of currentLevel) {
      for (const child of childrenByParent.get(parent) ?? []) {
        const nextDeg = (inDegree.get(child) ?? 1) - 1;
        inDegree.set(child, nextDeg);
        if (nextDeg === 0) {
          nextLevel.push(child);
        }
      }
    }
    nextLevel.sort();
    currentLevel = nextLevel;
  }

  if (order.length < selectedNames.length) {
    const remaining = selectedNames.filter((name) => !order.includes(name));
    throw new SchemaCycleError(findCyclePath(remaining, childrenByParent));
  }

  return { order, levels, selfReferences };
}
