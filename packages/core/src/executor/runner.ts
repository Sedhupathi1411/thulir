import type { TableRefResolver } from '../datagen/graph-resolver.ts';
import type { AnyDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import type { FactoryRegistry } from '../factory/types.ts';
import type { PlanGraph } from '../graph/plan.ts';
import type { RowRef, RowsRef, SeedMode } from '../graph/types.ts';
import type { SchemaMeta } from '../schema/types.ts';
import type { ReferenceDateInput } from '../seed/prng.ts';
import type { OrmAdapter } from './adapter.ts';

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

export function executePlan(
  _graph: PlanGraph,
  _schema: SchemaMeta,
  _factories: FactoryRegistry,
  _adapter: OrmAdapter,
  _options?: ExecutePlanOptions,
): Promise<SeedResult> {
  throw new Error('Not implemented: executePlan');
}
