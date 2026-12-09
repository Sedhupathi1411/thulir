import type { AnyDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import type { FactoryRegistry } from '../factory/types.ts';
import type { ExpandedPlan } from '../graph/types.ts';
import type { SchemaMeta } from '../schema/types.ts';
import type { SeedValue } from '../seed/hash.ts';
import type { ReferenceDateInput } from '../seed/prng.ts';
import type { UniqueTracker } from './unique.ts';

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
   * Parent columns that depend on child rows where the parent uses a DB-assigned
   * auto-increment PK and must be backfilled with a batched UPDATE after children insert.
   */
  readonly deferredUpdates: readonly DeferredDerivedCell[];
}

/**
 * Phase A cell-level DAG resolver: lazily resolves every `(row, column)` across
 * the expanded graph supporting `row`, bidirectional/multi-hop `related()`, and
 * `children()` aggregates independently of SQL insert order.
 */
export function resolveGraphValues(_input: ResolveGraphInput): Promise<ResolvedGraphResult> {
  throw new Error('Not implemented: resolveGraphValues');
}
