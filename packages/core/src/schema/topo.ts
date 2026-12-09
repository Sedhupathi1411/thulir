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

export function topologicalSort(
  _schema: SchemaMeta,
  _tableNames?: readonly string[],
): TopoSortResult {
  throw new Error('Not implemented: topologicalSort');
}
