import type { ColumnRule, FactoryDefinition } from '../factory/types.ts';
import type { DeferredFkEdge } from '../schema/topo.ts';
import type { SeedValue } from '../seed/hash.ts';
import type { CountSpec } from '../seed/prng.ts';

export const ROW_REF_SYMBOL = Symbol.for('thulir.rowRef');
export const ROWS_REF_SYMBOL = Symbol.for('thulir.rowsRef');
export const PICK_FROM_SYMBOL = Symbol.for('thulir.pickFrom');

export interface RowRef<out TRow = unknown> {
  readonly [ROW_REF_SYMBOL]: true;
  readonly id: string;
  readonly tableName: string;
  readonly __type?: () => TRow;
}

export interface RowsRef<out TRow = unknown> {
  readonly [ROWS_REF_SYMBOL]: true;
  readonly id: string;
  readonly tableName: string;
  readonly __type?: () => TRow;
}

export type RowSource<TRow = unknown> = RowsRef<TRow> | readonly (RowRef<TRow> | RowsRef<TRow>)[];

export interface PickFromRef<out TRow = unknown> {
  readonly [PICK_FROM_SYMBOL]: true;
  readonly source: RowSource<TRow>;
  /** Internal hint: prefer candidates not yet chosen by earlier rows for this FK column. */
  readonly distinct?: boolean;
  /** Internal hint: avoid picking the same row ID already bound to another FK to the same target table on this row. */
  readonly avoidSameRowTarget?: boolean;
  /**
   * Internal: a link Thulir makes itself. Any row of the parent table will do, so it is chosen after
   * the whole plan is known, together with the row's other links.
   */
  readonly auto?: boolean;
  /** Internal: with `auto`, stay null when no parent agrees with the row's other links. */
  readonly optional?: boolean;
}

export type FieldValueOrRef<
  TValue,
  TRow extends Record<string, unknown> = Record<string, unknown>,
  TExcludeKey extends keyof TRow = never,
> = ColumnRule<TRow, TValue, TExcludeKey> | RowRef<unknown> | PickFromRef<unknown>;

export type NodeOverrides<TRow extends Record<string, unknown>> = {
  readonly [K in keyof TRow]?: FieldValueOrRef<TRow[K], TRow, K>;
};

export type SeedMode = 'reset' | 'skipExisting' | 'append';

export type NodeKind = 'add' | 'addMany' | 'upsert' | 'upsertMany' | 'connect';

export interface BasePlanNode {
  readonly id: string;
  readonly groupPath: readonly string[];
  /** Ancestor row/rows refs captured from enclosing `forEach` scopes for scoped FK inheritance. */
  readonly scopedAncestors?: readonly RowRef[];
}

export interface RowPlanNode extends BasePlanNode {
  readonly kind: 'add' | 'addMany' | 'upsert';
  readonly tableName: string;
  readonly factory?: FactoryDefinition;
  readonly count: CountSpec;
  readonly overrides?: Readonly<Record<string, unknown>>;
  readonly upsertTargetColumns?: readonly string[];
  /** Columns the caller passed to `upsert`: the only ones an existing row may have updated. */
  readonly upsertProvidedColumns?: readonly string[];
  readonly forEachSource?: RowSource;
  readonly autoSynthesized?: boolean;
}

export interface UpsertManyPlanNode extends BasePlanNode {
  readonly kind: 'upsertMany';
  readonly tableName: string;
  readonly factory?: FactoryDefinition;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly upsertTargetColumns: readonly string[];
  /** Columns the caller passed, per entry in `rows`. */
  readonly upsertProvidedColumns?: readonly (readonly string[])[];
}

export interface ConnectPlanNode extends BasePlanNode {
  readonly kind: 'connect';
  readonly joinTableName: string;
  readonly factory?: FactoryDefinition;
  readonly left: RowSource;
  readonly right: RowSource;
  readonly perLeft: CountSpec;
  readonly leftFkColumn?: string;
  readonly rightFkColumn?: string;
  readonly overrides?: Readonly<Record<string, unknown>>;
  /** Made by `fillRemaining`: the right side is chosen like any other automatic link. */
  readonly autoSynthesized?: boolean;
}

export interface ForEachPlanNode extends BasePlanNode {
  readonly kind: 'forEach';
  readonly source: RowSource;
  readonly itemRef: RowRef;
  readonly children: readonly PlanNode[];
}

export type PlanNode = RowPlanNode | UpsertManyPlanNode | ConnectPlanNode | ForEachPlanNode;

export interface FillRemainingSpec {
  readonly count: CountSpec;
}

export type ValidationIssueCode =
  | 'DUPLICATE_GROUP'
  | 'UNGROUPED_SIBLING_COHORTS'
  | 'UNKNOWN_TABLE'
  | 'UNKNOWN_COLUMN'
  | 'NULL_IN_REQUIRED_COLUMN'
  | 'DUPLICATE_VALUE'
  | 'INVALID_FK_REF'
  | 'AMBIGUOUS_SCOPED_FK'
  | 'INVALID_CONNECT'
  | 'SCHEMA_CYCLE';

export interface ValidationIssue {
  readonly severity: 'error' | 'warning';
  readonly code: ValidationIssueCode;
  readonly message: string;
}

/** Thrown before anything is written, with every problem found in the plan. */
export class InvalidPlanError extends Error {
  readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    super(`Invalid seed plan:\n${issues.map((i) => `- [${i.code}] ${i.message}`).join('\n')}`);
    this.name = 'InvalidPlanError';
    this.issues = issues;
  }
}

export interface ExpandedRowEdge {
  readonly fkColumn: string;
  readonly targetTable: string;
  readonly targetColumn?: string;
  readonly targetRowId: string;
}

export interface ExpandedRowSpec {
  readonly rowId: string;
  readonly refId: string;
  readonly tableName: string;
  readonly rowPath: string;
  readonly index: number;
  readonly kind: NodeKind;
  readonly factory?: FactoryDefinition;
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly edges: readonly ExpandedRowEdge[];
  readonly upsertTargetColumns?: readonly string[];
  readonly upsertProvidedColumns?: readonly string[];
}

export interface ExpandedTableBatch {
  readonly tableName: string;
  readonly rows: readonly ExpandedRowSpec[];
}

export interface ExpandedPlan {
  readonly batches: readonly ExpandedTableBatch[];
  readonly rowsById: ReadonlyMap<string, ExpandedRowSpec>;
  /** Maps a plan handle (`RowRef.id` or `RowsRef.id`) to its materialized `rowId`s. */
  readonly rowIdsByRefId: ReadonlyMap<string, readonly string[]>;
  /** Circular/self-referencing FK edges deferred by topological sort. */
  readonly deferredFkEdges?: readonly DeferredFkEdge[];
}

export interface ScenarioWithOptions {
  readonly name?: string;
  readonly seed?: SeedValue;
}

export interface ScenarioDefinition<TPlan = unknown, TResult = void, TParams = void> {
  readonly name: string;
  readonly seed?: SeedValue;
  readonly params?: TParams;
  readonly build: (plan: TPlan, params: TParams) => TResult;
  with(params: TParams, options?: ScenarioWithOptions): ScenarioDefinition<TPlan, TResult, TParams>;
}
