import type {
  AnyDataset,
  ColumnMatcher,
  CountSpec,
  InspectReport,
  PickFromRef,
  PushOptions,
  ReferenceDateInput,
  RowRef,
  RowSource,
  RowsRef,
  ScenarioDefinition,
  SeedResult,
  SeedValue,
} from '@thulir/core';
import type { InferInsertModel, InferSelectModel, Table } from 'drizzle-orm';
import type { DrizzleDbLimits } from './adapter.ts';
import type { DrizzleSchemaInput } from './extract/index.ts';
import type { DrizzleColumnRule, DrizzleFactoryLike, DrizzleTableColumn } from './factory.ts';

export type DrizzleTarget<TTable extends Table> = TTable | DrizzleFactoryLike<TTable>;

export type DrizzleOverrides<TTable extends Table> = {
  readonly [K in keyof InferInsertModel<TTable>]?:
    | DrizzleColumnRule<TTable, InferInsertModel<TTable>[K], K & keyof InferSelectModel<TTable>>
    | RowRef<unknown>
    | PickFromRef<unknown>;
};

/**
 * Preserves required vs. optional insert keys from Drizzle's `InferInsertModel<TTable>`
 * so `upsert` / `upsertMany` catch missing `.notNull()` columns at compile time.
 */
export type DrizzleUpsertRow<TTable extends Table> = {
  readonly [K in keyof InferInsertModel<TTable>]:
    | DrizzleColumnRule<TTable, InferInsertModel<TTable>[K], K & keyof InferSelectModel<TTable>>
    | RowRef<unknown>
    | PickFromRef<unknown>;
};

export interface AddManyOptions<TTable extends Table> {
  readonly forEach?: RowSource;
  readonly overrides?: DrizzleOverrides<TTable>;
}

export interface ConnectOptions<TJoinTable extends Table> {
  readonly perLeft: CountSpec;
  readonly leftColumn?: DrizzleTableColumn<TJoinTable>;
  readonly rightColumn?: DrizzleTableColumn<TJoinTable>;
  readonly overrides?: DrizzleOverrides<TJoinTable>;
}

export interface UpsertOptions<TTable extends Table = Table> {
  readonly on: DrizzleTableColumn<TTable> | readonly DrizzleTableColumn<TTable>[];
}

export interface FillRemainingOptions {
  readonly count: CountSpec;
}

export interface DrizzlePlan {
  add<TTable extends Table>(
    target: DrizzleTarget<TTable>,
    overrides?: DrizzleOverrides<TTable>,
  ): RowRef<InferSelectModel<TTable>>;

  addMany<TTable extends Table>(
    target: DrizzleTarget<TTable>,
    count: CountSpec,
    overridesOrOptions?: DrizzleOverrides<TTable> | AddManyOptions<TTable>,
  ): RowsRef<InferSelectModel<TTable>>;

  upsert<TTable extends Table>(
    target: DrizzleTarget<TTable>,
    values: DrizzleUpsertRow<TTable>,
    options: UpsertOptions<TTable>,
  ): RowRef<InferSelectModel<TTable>>;

  upsertMany<TTable extends Table>(
    target: DrizzleTarget<TTable>,
    rows: readonly DrizzleUpsertRow<TTable>[],
    options: UpsertOptions<TTable>,
  ): RowsRef<InferSelectModel<TTable>>;

  connect<TJoinTable extends Table, TLeft = unknown, TRight = unknown>(
    joinTable: DrizzleTarget<TJoinTable>,
    left: RowSource<TLeft>,
    right: RowSource<TRight>,
    options: ConnectOptions<TJoinTable>,
  ): RowsRef<InferSelectModel<TJoinTable>>;

  forEach<TRow>(source: RowSource<TRow>, callback: (item: RowRef<TRow>) => void): void;

  group<TResult = void>(name: string, callback: () => TResult): TResult;

  include<TResult, TParams = void>(
    scenario: ScenarioDefinition<DrizzlePlan, TResult, TParams>,
  ): TResult;

  pickFrom<TRow>(source: RowSource<TRow>): PickFromRef<TRow>;

  fillRemaining(options: FillRemainingOptions): void;

  push(options?: PushOptions): Promise<SeedResult>;
}

export interface CreatePlanOptions extends DrizzleDbLimits {
  readonly seed?: SeedValue;
  readonly referenceDate?: ReferenceDateInput;
}

export interface ScenarioOptions {
  readonly seed?: SeedValue;
}

export interface CreateThulirOptions<TSchema extends DrizzleSchemaInput = DrizzleSchemaInput> {
  readonly schema: TSchema;
  /** Project-wide column matchers applied across all tables before built-in heuristics. */
  readonly matchers?: readonly ColumnMatcher[];
  /** User-defined correlated datasets (e.g. geo locations, currencies, industry/job pairs). */
  readonly datasets?: readonly AnyDataset[];
  /** Directory path (Node auto-discovery) or explicit array of factories (edge/workerd safe). */
  readonly factories?: string | readonly DrizzleFactoryLike[];
  readonly seed?: SeedValue;
  /** Fixed UTC reference date for deterministic `faker.date.*` and `ctx.now` values. */
  readonly referenceDate?: ReferenceDateInput;
  /** Database query/write chunking limits (e.g. `{ maxParams: 100 }` for Cloudflare D1). */
  readonly dbLimits?: DrizzleDbLimits;
}

export interface ThulirInstance {
  defineScenario<TResult = void, TParams = void>(
    name: string,
    build: (plan: DrizzlePlan, params: TParams) => TResult,
  ): ScenarioDefinition<DrizzlePlan, TResult, TParams>;
  defineScenario<TResult = void, TParams = void>(
    name: string,
    options: ScenarioOptions,
    build: (plan: DrizzlePlan, params: TParams) => TResult,
  ): ScenarioDefinition<DrizzlePlan, TResult, TParams>;

  createPlan(db: unknown, options?: CreatePlanOptions): DrizzlePlan;

  runScenario<TResult = void, TParams = void>(
    db: unknown,
    scenario: ScenarioDefinition<DrizzlePlan, TResult, TParams>,
    options?: PushOptions & CreatePlanOptions,
  ): Promise<SeedResult>;

  withTestPlan<TResult = void, TDb = unknown>(
    db: TDb,
    fn: (tx: TDb, plan: DrizzlePlan) => Promise<TResult>,
  ): Promise<TResult>;
  withTestPlan<TResult = void, TDb = unknown>(
    db: TDb,
    options: CreatePlanOptions,
    fn: (tx: TDb, plan: DrizzlePlan) => Promise<TResult>,
  ): Promise<TResult>;

  inspect(): InspectReport;
}

export function createThulir<TSchema extends DrizzleSchemaInput>(
  _options: CreateThulirOptions<TSchema>,
): ThulirInstance {
  throw new Error('Not implemented: createThulir');
}
