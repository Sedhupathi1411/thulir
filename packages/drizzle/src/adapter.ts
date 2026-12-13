import {
  type FindExistingOptions,
  type InsertBatchOptions,
  type OrmAdapter,
  topologicalSort,
  type UpdateBatchOptions,
  type UpsertBatchOptions,
} from '@thulir/core';
import { type AnyColumn, and, eq, getTableColumns, or, sql, type Table } from 'drizzle-orm';
import {
  type DrizzleDialect,
  type DrizzleSchemaInput,
  type ExtractedDrizzleSchema,
  extractDrizzleSchema,
} from './extract/index.ts';

export interface DrizzleDbLimits {
  /** Maximum bound parameters per SQL statement (e.g. 100 for Cloudflare D1, 65535 for Postgres). */
  readonly maxParams?: number;
  /** Maximum rows per INSERT/UPSERT chunk. */
  readonly batchSize?: number;
}

interface DrizzleLikeQuery extends PromiseLike<unknown> {
  values(rows: readonly Record<string, unknown>[]): DrizzleLikeQuery;
  set(values: Readonly<Record<string, unknown>>): DrizzleLikeQuery;
  where(condition: unknown): DrizzleLikeQuery;
  from(table: Table): DrizzleLikeQuery;
  onConflictDoNothing?: () => DrizzleLikeQuery;
  onConflictDoUpdate?: (config: {
    target: AnyColumn | AnyColumn[];
    set: Record<string, unknown>;
  }) => DrizzleLikeQuery;
  onDuplicateKeyUpdate?: (config: { set: Record<string, unknown> }) => DrizzleLikeQuery;
  returning?: () => Promise<Record<string, unknown>[]>;
}

interface DrizzleLikeDb {
  insert(table: Table): DrizzleLikeQuery;
  update(table: Table): DrizzleLikeQuery;
  delete(table: Table): DrizzleLikeQuery;
  select(): DrizzleLikeQuery;
  transaction?: <T>(fn: (tx: DrizzleLikeDb) => Promise<T>) => Promise<T>;
  rollback?: () => never;
}

function chunkRows<T extends Record<string, unknown>>(
  rows: readonly T[],
  limits?: DrizzleDbLimits,
): readonly (readonly T[])[] {
  if (rows.length === 0) return [];
  const first = rows[0];
  const colsPerRow = first ? Math.max(1, Object.keys(first).length) : 1;
  const maxByParams =
    limits?.maxParams && limits.maxParams > 0
      ? Math.max(1, Math.floor(limits.maxParams / colsPerRow))
      : Number.POSITIVE_INFINITY;
  const maxByBatch = limits?.batchSize && limits.batchSize > 0 ? limits.batchSize : 500;
  const chunkSize = Math.max(1, Math.min(maxByBatch, maxByParams));

  if (rows.length <= chunkSize) {
    return [rows];
  }

  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    chunks.push(rows.slice(i, i + chunkSize) as T[]);
  }
  return chunks;
}

function resolveColumnsByName(
  table: Table,
  names: readonly string[],
): {
  cols: AnyColumn[];
  byProp: ReadonlyMap<string, AnyColumn>;
  bySql: ReadonlyMap<string, AnyColumn>;
} {
  const tableCols = getTableColumns(table);
  const byProp = new Map<string, AnyColumn>();
  const bySql = new Map<string, AnyColumn>();
  for (const [prop, col] of Object.entries(tableCols)) {
    byProp.set(prop, col);
    bySql.set(col.name, col);
  }

  const cols: AnyColumn[] = [];
  for (const name of names) {
    const col = byProp.get(name) ?? bySql.get(name);
    if (!col) {
      throw new Error(`Column "${name}" not found on Drizzle table`);
    }
    cols.push(col);
  }
  return { cols, byProp, bySql };
}

function buildExcludedUpdateSet(
  dialect: DrizzleDialect,
  table: Table,
  sampleRow: Record<string, unknown>,
  targetCols: readonly AnyColumn[],
): Record<string, unknown> {
  const targetSqlNames = new Set(targetCols.map((c) => c.name));
  const tableCols = getTableColumns(table);
  const setObj: Record<string, unknown> = {};

  for (const [propName, col] of Object.entries(tableCols)) {
    if (targetSqlNames.has(col.name)) continue;
    if (!(propName in sampleRow)) continue;
    setObj[propName] =
      dialect === 'mysql' ? sql.raw(`VALUES(\`${col.name}\`)`) : sql.raw(`excluded."${col.name}"`);
  }

  return setObj;
}

const DRIZZLE_ENTITY_KIND = Symbol.for('drizzle:entityKind');

/**
 * Drizzle sessions that either do not support interactive SQL transactions
 * (D1, Neon HTTP, pg-proxy) or require strictly synchronous transaction callbacks
 * (Durable Object SQLite `transactionSync`, better-sqlite3).
 */
const NON_ASYNC_TX_SESSIONS = new Set([
  'SQLiteD1Session',
  'SQLiteDOSession',
  'NeonHttpSession',
  'PgRemoteSession',
  'BetterSQLiteSession',
]);

function supportsAsyncTransaction(drizzleDb: DrizzleLikeDb | undefined): boolean {
  if (!drizzleDb || typeof drizzleDb.transaction !== 'function') {
    return false;
  }
  const session = (drizzleDb as { session?: { constructor?: Record<symbol, unknown> } }).session;
  const sessionKind = session?.constructor?.[DRIZZLE_ENTITY_KIND];
  if (typeof sessionKind === 'string' && NON_ASYNC_TX_SESSIONS.has(sessionKind)) {
    return false;
  }
  return true;
}

export function createDrizzleAdapterFromExtracted(
  db: unknown,
  extracted: ExtractedDrizzleSchema,
  limits?: DrizzleDbLimits,
  inTransaction = false,
): OrmAdapter {
  const drizzleDb = db as DrizzleLikeDb | undefined;
  const alreadyInTx = inTransaction || typeof drizzleDb?.rollback === 'function';

  const getTableOrThrow = (tableName: string): Table => {
    const table = extracted.tablesByName.get(tableName);
    if (!table) {
      throw new Error(`Drizzle table "${tableName}" not found in schema`);
    }
    return table;
  };

  const adapter: OrmAdapter = {
    async runAtomic<T>(fn: (txAdapter: OrmAdapter) => Promise<T>): Promise<T> {
      if (
        !drizzleDb ||
        alreadyInTx ||
        !supportsAsyncTransaction(drizzleDb) ||
        typeof drizzleDb.transaction !== 'function'
      ) {
        return fn(adapter);
      }
      try {
        return await drizzleDb.transaction(async (tx) => {
          const txAdapter = createDrizzleAdapterFromExtracted(tx, extracted, limits, true);
          return fn(txAdapter);
        });
      } catch (err) {
        if (
          err instanceof Error &&
          /transactions are not supported|no transactions support|cannot start a transaction|transactionSync/i.test(
            err.message,
          )
        ) {
          return fn(adapter);
        }
        throw err;
      }
    },

    async resetTables(reverseTableOrder: readonly string[]): Promise<void> {
      if (!drizzleDb) return;
      const { deferredFkEdges } = topologicalSort(extracted.schema);
      const nullableNullPatches = new Map<string, Record<string, null>>();
      for (const edge of deferredFkEdges) {
        if (!edge.nullable) continue;
        let patch = nullableNullPatches.get(edge.table);
        if (!patch) {
          patch = {};
          nullableNullPatches.set(edge.table, patch);
        }
        patch[edge.propertyName] = null;
      }

      // Clear nullable cyclic/self-ref FKs via ORM update before deleting rows
      for (const [tableName, nullPatch] of nullableNullPatches) {
        const table = extracted.tablesByName.get(tableName);
        if (!table) continue;
        await drizzleDb.update(table).set(nullPatch);
      }

      for (const tableName of reverseTableOrder) {
        const table = extracted.tablesByName.get(tableName);
        if (!table) continue;
        await drizzleDb.delete(table);
      }
    },

    async insertBatch(options: InsertBatchOptions): Promise<readonly Record<string, unknown>[]> {
      if (!drizzleDb || options.rows.length === 0) return [];
      const table = getTableOrThrow(options.tableName);
      const results: Record<string, unknown>[] = [];

      for (const chunk of chunkRows(options.rows, limits)) {
        let query = drizzleDb.insert(table).values(chunk);
        if (options.skipExisting && typeof query.onConflictDoNothing === 'function') {
          query = query.onConflictDoNothing();
        }
        if (typeof query.returning === 'function') {
          const returned = await query.returning();
          results.push(...returned);
        } else {
          await query;
          results.push(...chunk);
        }
      }

      return results;
    },

    async upsertBatch(options: UpsertBatchOptions): Promise<readonly Record<string, unknown>[]> {
      if (!drizzleDb || options.rows.length === 0) return [];
      const table = getTableOrThrow(options.tableName);
      const { cols: targetCols } = resolveColumnsByName(table, options.targetColumns);
      const results: Record<string, unknown>[] = [];

      for (const chunk of chunkRows(options.rows, limits)) {
        const sample = chunk[0];
        if (!sample) continue;
        let query = drizzleDb.insert(table).values(chunk);
        const setObj = buildExcludedUpdateSet(extracted.dialect, table, sample, targetCols);

        if (Object.keys(setObj).length === 0) {
          if (typeof query.onConflictDoNothing === 'function') {
            query = query.onConflictDoNothing();
          }
        } else if (
          extracted.dialect === 'mysql' &&
          typeof query.onDuplicateKeyUpdate === 'function'
        ) {
          query = query.onDuplicateKeyUpdate({ set: setObj });
        } else if (typeof query.onConflictDoUpdate === 'function') {
          query = query.onConflictDoUpdate({
            target: targetCols.length === 1 ? (targetCols[0] as AnyColumn) : targetCols,
            set: setObj,
          });
        }

        if (typeof query.returning === 'function') {
          const returned = await query.returning();
          results.push(...returned);
        } else {
          await query;
          results.push(...chunk);
        }
      }

      return results;
    },

    async updateBatch(options: UpdateBatchOptions): Promise<void> {
      if (!drizzleDb || options.updates.length === 0) return;
      const table = getTableOrThrow(options.tableName);
      const tableCols = getTableColumns(table);

      for (const patch of options.updates) {
        const predicates = Object.entries(patch.where).map(([key, value]) => {
          const col = tableCols[key] ?? Object.values(tableCols).find((c) => c.name === key);
          if (!col) {
            throw new Error(
              `Column "${key}" not found on table "${options.tableName}" for updateBatch`,
            );
          }
          return eq(col, value);
        });
        if (predicates.length === 0) continue;
        const condition = predicates.length === 1 ? predicates[0] : and(...predicates);
        await drizzleDb.update(table).set(patch.values).where(condition);
      }
    },

    async findExisting(options: FindExistingOptions): Promise<readonly Record<string, unknown>[]> {
      if (!drizzleDb || options.keys.length === 0) return [];
      const table = getTableOrThrow(options.tableName);
      const { cols } = resolveColumnsByName(table, options.matchColumns);
      const results: Record<string, unknown>[] = [];

      for (const chunk of chunkRows(options.keys, limits)) {
        const keyPredicates = chunk.map((keyObj) => {
          const parts = cols.map((col, idx) => {
            const matchName = options.matchColumns[idx] ?? col.name;
            const value = matchName in keyObj ? keyObj[matchName] : keyObj[col.name];
            return eq(col, value);
          });
          return parts.length === 1 ? parts[0] : and(...parts);
        });

        const whereClause = keyPredicates.length === 1 ? keyPredicates[0] : or(...keyPredicates);
        const rows = (await drizzleDb.select().from(table).where(whereClause)) as unknown as Record<
          string,
          unknown
        >[];
        results.push(...rows);
      }

      return results;
    },
  };

  return adapter;
}

export function createDrizzleAdapter(
  db: unknown,
  schema: DrizzleSchemaInput,
  limits?: DrizzleDbLimits,
): OrmAdapter {
  const extracted = extractDrizzleSchema(schema);
  return createDrizzleAdapterFromExtracted(db, extracted, limits);
}
