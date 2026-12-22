import {
  type AnyDataset,
  type ColumnMatcher,
  type CountSpec,
  createFactoryRegistry,
  executePlan,
  type FactoryDefinition,
  type FactoryRegistry,
  type InspectReport,
  inspectSchema,
  PICK_FROM_SYMBOL,
  type PickFromRef,
  type PlanGraph,
  type PlanNode,
  type PushOptions,
  type ReferenceDateInput,
  ROW_REF_SYMBOL,
  ROWS_REF_SYMBOL,
  type RowRef,
  type RowSource,
  type RowsRef,
  type ScenarioDefinition,
  type ScenarioWithOptions,
  type SchemaMeta,
  type SeedResult,
  type SeedValue,
  type TableRefResolver,
} from '@thulir/core';
import {
  type AnyColumn,
  type InferInsertModel,
  type InferSelectModel,
  isTable,
  sql,
  type Table,
} from 'drizzle-orm';
import {
  createDrizzleAdapterFromExtracted,
  type DrizzleDbLimits,
  NON_ASYNC_TX_SESSIONS,
  SYNC_SESSIONS,
} from './adapter.ts';
import {
  type DrizzleSchemaInput,
  extractDrizzleSchema,
  getDrizzleTableName,
} from './extract/index.ts';
import type { DrizzleColumnRule, DrizzleFactoryLike, DrizzleTableColumn } from './factory.ts';
import { decideReset, describeTarget, getDrizzleSessionKind, type ResetTargets } from './target.ts';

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
  /** Databases `mode: 'reset'` may clear without being named, or must never clear. */
  readonly targets?: ResetTargets;
}

export const THULIR_INTERNALS = Symbol.for('thulir.internals');

export interface ThulirInternals {
  readonly schema: SchemaMeta;
  readonly factories: FactoryRegistry;
  readonly factoriesDir?: string;
  readonly matchers?: readonly ColumnMatcher[];
  readonly datasets?: readonly AnyDataset[];
  readonly referenceDate?: ReferenceDateInput;
  readonly defaultSeed: SeedValue;
  readonly targets?: ResetTargets;
  readonly tableRefResolver: TableRefResolver;
  buildScenarioGraph<TResult = void, TParams = void>(
    scenario: ScenarioDefinition<DrizzlePlan, TResult, TParams>,
    seedOverride?: SeedValue,
  ): PlanGraph;
}

export interface ThulirInstance {
  readonly [THULIR_INTERNALS]?: ThulirInternals;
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

const TEST_ROLLBACK_SENTINEL = Symbol('thulir.testRollback');

function isDrizzleRollbackError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = (err as { name?: unknown }).name;
  const message = (err as { message?: unknown }).message;
  return name === 'TransactionRollbackError' || message === 'Rollback';
}

/** For drivers whose own `transaction()` cannot wait for async callbacks. */
async function runInRolledBackSqlite<TResult>(
  db: unknown,
  fn: () => Promise<TResult>,
): Promise<TResult> {
  const sqlite = db as { run(query: unknown): unknown; $client?: { inTransaction?: unknown } };
  if (sqlite.$client?.inTransaction === true) {
    throw new Error(
      'withTestPlan cannot start: this SQLite connection is already in a transaction. Run tests that share a connection one at a time (not test.concurrent), or give each its own database.',
    );
  }
  sqlite.run(sql`BEGIN`);
  try {
    return await fn();
  } finally {
    // SQLite may have rolled back by itself after a fatal error
    if (sqlite.$client?.inTransaction !== false) sqlite.run(sql`ROLLBACK`);
  }
}

function unwrapTarget<TTable extends Table>(
  target: DrizzleTarget<TTable>,
): { tableName: string; factory?: FactoryDefinition } {
  if (isTable(target)) {
    return { tableName: getDrizzleTableName(target) };
  }
  return {
    tableName: getDrizzleTableName(target.table),
    factory: target.definition as unknown as FactoryDefinition,
  };
}

function normalizeOnColumns(on: AnyColumn | readonly AnyColumn[]): readonly string[] {
  return Array.isArray(on)
    ? (on as readonly AnyColumn[]).map((c) => c.name)
    : [(on as AnyColumn).name];
}

/** Columns the caller wrote themselves, before parents or defaults are filled in. */
function providedColumns(values: object): readonly string[] {
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
}

function isAddManyOptions<TTable extends Table>(
  value: DrizzleOverrides<TTable> | AddManyOptions<TTable> | undefined,
): value is AddManyOptions<TTable> {
  if (!value || typeof value !== 'object') return false;
  return 'forEach' in value || 'overrides' in value;
}

function createScenarioObject<TResult, TParams>(
  name: string,
  seed: SeedValue | undefined,
  params: TParams | undefined,
  build: (plan: DrizzlePlan, params: TParams) => TResult,
): ScenarioDefinition<DrizzlePlan, TResult, TParams> {
  return {
    name,
    ...(seed !== undefined ? { seed } : {}),
    ...(params !== undefined ? { params } : {}),
    build,
    with(nextParams: TParams, withOptions?: ScenarioWithOptions) {
      return createScenarioObject(
        withOptions?.name ?? name,
        withOptions?.seed ?? seed,
        nextParams,
        build,
      );
    },
  };
}

export function createThulir<TSchema extends DrizzleSchemaInput>(
  options: CreateThulirOptions<TSchema>,
): ThulirInstance {
  const extracted = extractDrizzleSchema(options.schema);
  const factories = createFactoryRegistry(
    Array.isArray(options.factories)
      ? options.factories.map((f) => f.definition as unknown as FactoryDefinition)
      : undefined,
  );
  const defaultSeed: SeedValue = options.seed ?? 'default';

  const createPlanInternal = (
    db: unknown,
    planOptions: CreatePlanOptions | undefined,
    isScenario: boolean,
    inTransaction: boolean,
    onCaptureGraph?: (graph: PlanGraph) => void,
  ): DrizzlePlan => {
    const rootSeed: SeedValue = planOptions?.seed ?? defaultSeed;
    const referenceDate = planOptions?.referenceDate ?? options.referenceDate;
    const limits: DrizzleDbLimits = {
      maxParams: planOptions?.maxParams ?? options.dbLimits?.maxParams,
      batchSize: planOptions?.batchSize ?? options.dbLimits?.batchSize,
    };

    const nodes: PlanNode[] = [];
    const groupStack: string[] = [];
    const declaredGroupsByScope = new Map<string, Set<string>>();
    const duplicateGroups: string[] = [];
    const forEachScopeStack: string[] = [];
    let fillRemainingSpec: FillRemainingOptions | undefined;
    let refCounter = 0;

    const nextId = (prefix: string): string => `${prefix}_${refCounter++}`;

    const plan: DrizzlePlan = {
      add<TTable extends Table>(
        target: DrizzleTarget<TTable>,
        overrides?: DrizzleOverrides<TTable>,
      ): RowRef<InferSelectModel<TTable>> {
        const { tableName, factory } = unwrapTarget(target);
        const id = nextId('row');
        nodes.push({
          id,
          kind: 'add',
          tableName,
          factory,
          count: 1,
          groupPath: [...groupStack],
          overrides: overrides as Readonly<Record<string, unknown>> | undefined,
        });
        return {
          [ROW_REF_SYMBOL]: true,
          id,
          tableName,
        };
      },

      addMany<TTable extends Table>(
        target: DrizzleTarget<TTable>,
        count: CountSpec,
        overridesOrOptions?: DrizzleOverrides<TTable> | AddManyOptions<TTable>,
      ): RowsRef<InferSelectModel<TTable>> {
        const { tableName, factory } = unwrapTarget(target);
        const id = nextId('rows');
        const opts = isAddManyOptions(overridesOrOptions)
          ? overridesOrOptions
          : { overrides: overridesOrOptions };

        nodes.push({
          id,
          kind: 'addMany',
          tableName,
          factory,
          count,
          groupPath: [...groupStack],
          forEachSource: opts.forEach,
          overrides: opts.overrides as Readonly<Record<string, unknown>> | undefined,
        });
        return {
          [ROWS_REF_SYMBOL]: true,
          id,
          tableName,
        };
      },

      upsert<TTable extends Table>(
        target: DrizzleTarget<TTable>,
        values: DrizzleUpsertRow<TTable>,
        upsertOpts: UpsertOptions<TTable>,
      ): RowRef<InferSelectModel<TTable>> {
        const { tableName, factory } = unwrapTarget(target);
        const id = nextId('upsert');
        nodes.push({
          id,
          kind: 'upsert',
          tableName,
          factory,
          count: 1,
          groupPath: [...groupStack],
          overrides: values as Readonly<Record<string, unknown>>,
          upsertTargetColumns: normalizeOnColumns(upsertOpts.on),
          upsertProvidedColumns: providedColumns(values),
        });
        return {
          [ROW_REF_SYMBOL]: true,
          id,
          tableName,
        };
      },

      upsertMany<TTable extends Table>(
        target: DrizzleTarget<TTable>,
        rows: readonly DrizzleUpsertRow<TTable>[],
        upsertOpts: UpsertOptions<TTable>,
      ): RowsRef<InferSelectModel<TTable>> {
        const { tableName, factory } = unwrapTarget(target);
        const id = nextId('upsertMany');
        nodes.push({
          id,
          kind: 'upsertMany',
          tableName,
          factory,
          groupPath: [...groupStack],
          rows: rows as readonly Readonly<Record<string, unknown>>[],
          upsertTargetColumns: normalizeOnColumns(upsertOpts.on),
          upsertProvidedColumns: rows.map((row) => providedColumns(row)),
        });
        return {
          [ROWS_REF_SYMBOL]: true,
          id,
          tableName,
        };
      },

      connect<TJoinTable extends Table, TLeft = unknown, TRight = unknown>(
        joinTable: DrizzleTarget<TJoinTable>,
        left: RowSource<TLeft>,
        right: RowSource<TRight>,
        connectOpts: ConnectOptions<TJoinTable>,
      ): RowsRef<InferSelectModel<TJoinTable>> {
        const { tableName, factory } = unwrapTarget(joinTable);
        const id = nextId('connect');
        nodes.push({
          id,
          kind: 'connect',
          joinTableName: tableName,
          factory,
          left,
          right,
          perLeft: connectOpts.perLeft,
          leftFkColumn: connectOpts.leftColumn?.name,
          rightFkColumn: connectOpts.rightColumn?.name,
          groupPath: [...groupStack],
          overrides: connectOpts.overrides as Readonly<Record<string, unknown>> | undefined,
        });
        return {
          [ROWS_REF_SYMBOL]: true,
          id,
          tableName,
        };
      },

      forEach<TRow>(source: RowSource<TRow>, callback: (item: RowRef<TRow>) => void): void {
        const forEachId = nextId('forEach');
        const itemRef: RowRef<TRow> = {
          [ROW_REF_SYMBOL]: true,
          id: nextId('item'),
          tableName: Array.isArray(source)
            ? ((source[0] as RowRef | RowsRef | undefined)?.tableName ?? '')
            : (source as RowsRef).tableName,
        };
        const parentNodesLen = nodes.length;
        forEachScopeStack.push(forEachId);
        try {
          callback(itemRef);
        } finally {
          forEachScopeStack.pop();
        }
        const childNodes = nodes.splice(parentNodesLen);
        nodes.push({
          id: forEachId,
          kind: 'forEach',
          source,
          itemRef,
          groupPath: [...groupStack],
          children: childNodes,
        });
      },

      group<TResult = void>(name: string, callback: () => TResult): TResult {
        const scopeKey = `${forEachScopeStack.join('>')}::${groupStack.join('/')}`;
        let seen = declaredGroupsByScope.get(scopeKey);
        if (!seen) {
          seen = new Set<string>();
          declaredGroupsByScope.set(scopeKey, seen);
        }
        if (seen.has(name)) {
          duplicateGroups.push(groupStack.length > 0 ? `${groupStack.join('/')}/${name}` : name);
        } else {
          seen.add(name);
        }
        groupStack.push(name);
        try {
          return callback();
        } finally {
          groupStack.pop();
        }
      },

      include<TResult, TParams = void>(
        scenario: ScenarioDefinition<DrizzlePlan, TResult, TParams>,
      ): TResult {
        return scenario.build(plan, scenario.params as TParams);
      },

      pickFrom<TRow>(source: RowSource<TRow>): PickFromRef<TRow> {
        return {
          [PICK_FROM_SYMBOL]: true,
          source,
        };
      },

      fillRemaining(fillOpts: FillRemainingOptions): void {
        fillRemainingSpec = fillOpts;
      },

      async push(pushOptions?: PushOptions): Promise<SeedResult> {
        const graph: PlanGraph = {
          rootSeed,
          isScenario,
          nodes,
          ...(fillRemainingSpec ? { fillRemaining: fillRemainingSpec } : {}),
          ...(duplicateGroups.length > 0 ? { duplicateGroups } : {}),
        };
        if (onCaptureGraph) {
          onCaptureGraph(graph);
          return {
            get: () => {
              throw new Error('Cannot read SeedResult during static graph capture');
            },
            summary: { rootSeed, tables: [], totalRows: 0 },
          };
        }
        // withTestPlan always rolls back, so only real writes need a confirmed target
        if (pushOptions?.mode === 'reset' && !pushOptions.dryRun && !inTransaction && db) {
          const decision = decideReset(describeTarget(db), pushOptions.target, options.targets);
          if (!decision.allowed) throw new Error(decision.message);
        }
        const adapter = createDrizzleAdapterFromExtracted(db, extracted, limits, inTransaction);
        return executePlan(graph, extracted.schema, factories, adapter, {
          ...pushOptions,
          matchers: options.matchers,
          datasets: options.datasets,
          referenceDate,
          tableRefResolver: {
            resolveTableName: (ref) => (isTable(ref) ? getDrizzleTableName(ref) : undefined),
            resolveColumnName: (colRef) =>
              typeof colRef === 'object' && colRef !== null && 'name' in colRef
                ? String((colRef as { name: unknown }).name)
                : undefined,
          },
        });
      },
    };

    return plan;
  };

  function defineScenario<TResult = void, TParams = void>(
    name: string,
    build: (plan: DrizzlePlan, params: TParams) => TResult,
  ): ScenarioDefinition<DrizzlePlan, TResult, TParams>;
  function defineScenario<TResult = void, TParams = void>(
    name: string,
    scenarioOptions: ScenarioOptions,
    build: (plan: DrizzlePlan, params: TParams) => TResult,
  ): ScenarioDefinition<DrizzlePlan, TResult, TParams>;
  function defineScenario<TResult = void, TParams = void>(
    name: string,
    optionsOrBuild: ScenarioOptions | ((plan: DrizzlePlan, params: TParams) => TResult),
    maybeBuild?: (plan: DrizzlePlan, params: TParams) => TResult,
  ): ScenarioDefinition<DrizzlePlan, TResult, TParams> {
    if (typeof optionsOrBuild === 'function') {
      return createScenarioObject(name, undefined, undefined, optionsOrBuild);
    }
    if (!maybeBuild) {
      throw new Error(`defineScenario("${name}") requires a builder function`);
    }
    return createScenarioObject(name, optionsOrBuild.seed, undefined, maybeBuild);
  }

  function withTestPlan<TResult = void, TDb = unknown>(
    db: TDb,
    fn: (tx: TDb, plan: DrizzlePlan) => Promise<TResult>,
  ): Promise<TResult>;
  function withTestPlan<TResult = void, TDb = unknown>(
    db: TDb,
    planOptions: CreatePlanOptions,
    fn: (tx: TDb, plan: DrizzlePlan) => Promise<TResult>,
  ): Promise<TResult>;
  async function withTestPlan<TResult = void, TDb = unknown>(
    db: TDb,
    optionsOrFn: CreatePlanOptions | ((tx: TDb, plan: DrizzlePlan) => Promise<TResult>),
    maybeFn?: (tx: TDb, plan: DrizzlePlan) => Promise<TResult>,
  ): Promise<TResult> {
    const planOptions = typeof optionsOrFn === 'function' ? undefined : optionsOrFn;
    const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn;
    if (!fn) {
      throw new Error('withTestPlan requires a test callback function');
    }

    // Its own seed: with the default one it would regenerate rows that a scenario already seeded
    const testPlanOptions = { ...planOptions, seed: planOptions?.seed ?? `test:${defaultSeed}` };

    const sessionKind = getDrizzleSessionKind(db);
    if (sessionKind && SYNC_SESSIONS.has(sessionKind)) {
      return runInRolledBackSqlite(db, () =>
        fn(db, createPlanInternal(db, testPlanOptions, false, true)),
      );
    }

    const txDb = db as {
      transaction?: <T>(cb: (tx: { rollback?: () => never }) => Promise<T>) => Promise<T>;
    };
    if (
      typeof txDb.transaction !== 'function' ||
      (sessionKind && NON_ASYNC_TX_SESSIONS.has(sessionKind))
    ) {
      throw new Error(
        `withTestPlan needs a driver with interactive transactions, and "${describeTarget(db).address}" has none, so its rows could not be rolled back. Run these tests on a local SQLite, PGlite or Postgres database, or seed a throwaway database with runScenario({ mode: 'reset' }).`,
      );
    }

    let result!: TResult;
    let userError: unknown;
    let hasUserError = false;

    try {
      await txDb.transaction(async (tx) => {
        const plan = createPlanInternal(tx, testPlanOptions, false, true);
        try {
          result = await fn(tx as unknown as TDb, plan);
        } catch (err) {
          userError = err;
          hasUserError = true;
        }
        if (typeof tx.rollback === 'function') {
          tx.rollback();
        }
        throw TEST_ROLLBACK_SENTINEL;
      });
    } catch (err) {
      if (hasUserError) {
        throw userError;
      }
      if (err !== TEST_ROLLBACK_SENTINEL && !isDrizzleRollbackError(err)) {
        throw err;
      }
    }

    return result;
  }

  const tableRefResolver: TableRefResolver = {
    resolveTableName: (ref) => (isTable(ref) ? getDrizzleTableName(ref) : undefined),
    resolveColumnName: (colRef) =>
      typeof colRef === 'object' && colRef !== null && 'name' in colRef
        ? String((colRef as { name: unknown }).name)
        : undefined,
  };

  const buildPlanGraphFromBuilder = (
    rootSeed: SeedValue,
    isScenario: boolean,
    callback: (plan: DrizzlePlan) => void,
  ): PlanGraph => {
    let capturedGraph!: PlanGraph;
    const plan = createPlanInternal(undefined, { seed: rootSeed }, isScenario, false, (g) => {
      capturedGraph = g;
    });
    callback(plan);
    void plan.push({ dryRun: true });
    return capturedGraph;
  };

  return {
    [THULIR_INTERNALS]: {
      schema: extracted.schema,
      factories,
      ...(typeof options.factories === 'string' ? { factoriesDir: options.factories } : {}),
      matchers: options.matchers,
      datasets: options.datasets,
      referenceDate: options.referenceDate,
      defaultSeed,
      targets: options.targets,
      tableRefResolver,
      buildScenarioGraph(scenario, seedOverride) {
        const effectiveSeed = seedOverride ?? scenario.seed ?? defaultSeed;
        return buildPlanGraphFromBuilder(effectiveSeed, true, (plan) => {
          scenario.build(plan, scenario.params as never);
        });
      },
    },
    defineScenario,
    createPlan(db: unknown, planOptions?: CreatePlanOptions): DrizzlePlan {
      return createPlanInternal(db, planOptions, false, false);
    },
    async runScenario<TResult = void, TParams = void>(
      db: unknown,
      scenario: ScenarioDefinition<DrizzlePlan, TResult, TParams>,
      runOptions?: PushOptions & CreatePlanOptions,
    ): Promise<SeedResult> {
      const mergedOptions: CreatePlanOptions = {
        ...runOptions,
        seed: runOptions?.seed ?? scenario.seed ?? defaultSeed,
      };
      const plan = createPlanInternal(db, mergedOptions, true, false);
      scenario.build(plan, scenario.params as TParams);
      return plan.push(runOptions);
    },
    withTestPlan,
    inspect(): InspectReport {
      return inspectSchema(extracted.schema, {
        factories,
        matchers: options.matchers,
        datasets: options.datasets,
      });
    },
  };
}
