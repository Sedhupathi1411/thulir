import type { AnyDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import type {
  ColumnGeneratorContext,
  ColumnRule,
  FactoryDefinition,
  FactoryRegistry,
  SaltedColumnRule,
} from '../factory/types.ts';
import type { ExpandedPlan, ExpandedRowSpec } from '../graph/types.ts';
import type { ColumnMeta, SchemaMeta, TableMeta } from '../schema/types.ts';
import { deriveCellSeed, type SeedValue } from '../seed/hash.ts';
import { createCellFaker, type ReferenceDateInput, resolveReferenceDate } from '../seed/prng.ts';
import { inferColumnValue } from './infer.ts';
import { generateUniqueValue, type UniqueTracker } from './unique.ts';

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

function isSaltedRule(value: unknown): value is SaltedColumnRule<Record<string, unknown>, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'seed' in value &&
    'generate' in value &&
    typeof (value as { generate: unknown }).generate === 'function'
  );
}

function resolveFactoryColumnRule(
  factory: FactoryDefinition | undefined,
  column: ColumnMeta,
): ColumnRule<Record<string, unknown>, unknown> | undefined {
  if (!factory) return undefined;
  // Active traits override base factory columns in order
  for (let i = factory.activeTraits.length - 1; i >= 0; i--) {
    const traitName = factory.activeTraits[i];
    if (!traitName) continue;
    const traitRules = factory.traits[traitName];
    if (!traitRules) continue;
    if (column.propertyName in traitRules) {
      return traitRules[column.propertyName];
    }
    if (column.name in traitRules) {
      return traitRules[column.name];
    }
  }

  if (column.propertyName in factory.columns) {
    return factory.columns[column.propertyName];
  }
  if (column.name in factory.columns) {
    return factory.columns[column.name];
  }
  return undefined;
}

async function resolveRuleValue(
  rule: ColumnRule<Record<string, unknown>, unknown>,
  rowSpec: ExpandedRowSpec,
  table: TableMeta,
  column: ColumnMeta,
  rootSeed: SeedValue,
  now: Date,
  resolvedRow: Record<string, unknown>,
  attempt: number,
): Promise<unknown> {
  const columnSalt = isSaltedRule(rule) ? rule.seed : undefined;
  const generator = isSaltedRule(rule) ? rule.generate : typeof rule === 'function' ? rule : null;

  if (!generator) {
    return rule;
  }

  const seed = deriveCellSeed({
    rootSeed,
    rowPath: attempt > 0 ? `${rowSpec.rowPath}#retry:${attempt}` : rowSpec.rowPath,
    table: table.name,
    column: column.name,
    tableSalt: rowSpec.factory?.seed,
    columnSalt,
  });

  const ctx: ColumnGeneratorContext<Record<string, unknown>> = {
    faker: createCellFaker(seed, now),
    now: new Date(now.getTime()),
    row: resolvedRow,
    related: () => {
      throw new Error('related() graph traversal is implemented in Phase 2');
    },
    children: () => {
      throw new Error('children() graph aggregation is implemented in Phase 2');
    },
    index: rowSpec.index,
    rowPath: rowSpec.rowPath,
  };

  return generator(ctx);
}

/**
 * Phase A cell-level DAG resolver.
 * Phase 1 implements direct overrides, factory/trait rules, SQL fallback, and UNIQUE retries;
 * Phase 2 extends this with full 3-state lazy `row` Proxy, `related()`, `children()`,
 * `matchers`, `datasets`, and Suspense-style async replay.
 */
export async function resolveGraphValues(input: ResolveGraphInput): Promise<ResolvedGraphResult> {
  const { schema, plan, rootSeed, uniqueTracker } = input;
  const now = resolveReferenceDate(input.referenceDate);
  const valuesByRowId = new Map<string, Record<string, unknown>>();

  for (const batch of plan.batches) {
    const table = schema.tables.get(batch.tableName);
    if (!table) {
      throw new Error(`Unknown table "${batch.tableName}" during graph resolution`);
    }

    for (const rowSpec of batch.rows) {
      const resolvedRow: Record<string, unknown> = {};
      const boundFkCols = new Set(rowSpec.edges.map((e) => e.fkColumn));

      for (const column of table.columns) {
        // Bound FK edges are populated in Phase B from materialized parent DB rows
        if (boundFkCols.has(column.propertyName) || boundFkCols.has(column.name)) {
          continue;
        }

        const hasExplicitOverride =
          column.propertyName in rowSpec.overrides || column.name in rowSpec.overrides;
        const explicitValue =
          column.propertyName in rowSpec.overrides
            ? rowSpec.overrides[column.propertyName]
            : rowSpec.overrides[column.name];

        // Omit auto-increment PKs unless explicitly overridden so the DB assigns them
        if (column.autoIncrement && !hasExplicitOverride) {
          continue;
        }

        const factoryRule = hasExplicitOverride
          ? undefined
          : resolveFactoryColumnRule(rowSpec.factory, column);

        const produceAttempt = async (attempt: number): Promise<unknown> => {
          if (hasExplicitOverride) {
            return resolveRuleValue(
              explicitValue as ColumnRule<Record<string, unknown>, unknown>,
              rowSpec,
              table,
              column,
              rootSeed,
              now,
              resolvedRow,
              attempt,
            );
          }

          if (factoryRule !== undefined) {
            return resolveRuleValue(
              factoryRule,
              rowSpec,
              table,
              column,
              rootSeed,
              now,
              resolvedRow,
              attempt,
            );
          }

          const seed = deriveCellSeed({
            rootSeed,
            rowPath: attempt > 0 ? `${rowSpec.rowPath}#retry:${attempt}` : rowSpec.rowPath,
            table: table.name,
            column: column.name,
            tableSalt: rowSpec.factory?.seed,
          });

          return inferColumnValue(table, column, {
            faker: createCellFaker(seed, now),
            now: new Date(now.getTime()),
            row: resolvedRow,
            table,
            column,
            attempt,
          });
        };

        const finalValue =
          column.unique && !hasExplicitOverride
            ? await generateUniqueValue(table, column, uniqueTracker, produceAttempt)
            : await produceAttempt(0);

        // Claim explicit unique values too so generated rows won't collide with them
        if (
          column.unique &&
          hasExplicitOverride &&
          finalValue !== null &&
          finalValue !== undefined
        ) {
          const constraintKey = `${table.name}.${column.name}`;
          const serialized =
            finalValue instanceof Date
              ? `date:${finalValue.toISOString()}`
              : typeof finalValue === 'string'
                ? `str:${finalValue}`
                : `${typeof finalValue}:${String(finalValue)}`;
          uniqueTracker.tryClaim(constraintKey, serialized);
        }

        resolvedRow[column.propertyName] = finalValue;
      }

      valuesByRowId.set(rowSpec.rowId, resolvedRow);
    }
  }

  return {
    valuesByRowId,
    deferredUpdates: [],
  };
}
