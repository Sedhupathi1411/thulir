export interface InsertBatchOptions {
  readonly tableName: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly skipExisting?: boolean;
  readonly conflictColumns?: readonly string[];
}

export interface UpsertBatchOptions {
  readonly tableName: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly targetColumns: readonly string[];
  /** Columns to update when the row already exists. Everything else keeps its stored value. */
  readonly updateColumns: readonly string[];
}

export interface UpdateRowPatch {
  readonly where: Readonly<Record<string, unknown>>;
  readonly values: Readonly<Record<string, unknown>>;
}

export interface UpdateBatchOptions {
  readonly tableName: string;
  readonly updates: readonly UpdateRowPatch[];
}

export interface FindExistingOptions {
  readonly tableName: string;
  readonly matchColumns: readonly string[];
  readonly keys: readonly Record<string, unknown>[];
}

/**
 * ORM-agnostic persistence boundary implemented by each ORM adapter
 * (e.g. @thulir/drizzle, and @thulir/prisma in Phase 2).
 */
export interface OrmAdapter {
  /** False when a failed run cannot be rolled back (D1, Neon HTTP, Durable Objects). */
  readonly canRollBack: boolean;
  /** Executes the seeding workflow inside a transaction or batch when supported. */
  runAtomic<T>(fn: (adapter: OrmAdapter) => Promise<T>): Promise<T>;
  /** Clears tables in reverse topological order. */
  resetTables(reverseTableOrder: readonly string[]): Promise<void>;
  /** Inserts a batch of rows and returns the materialized rows (including DB-generated PKs). */
  insertBatch(options: InsertBatchOptions): Promise<readonly Record<string, unknown>[]>;
  /** Upserts reference/system rows and returns the materialized rows. */
  upsertBatch(options: UpsertBatchOptions): Promise<readonly Record<string, unknown>[]>;
  /**
   * Updates derived columns after child inserts (e.g. serial-PK parent aggregates
   * or nullable self-referencing FKs).
   */
  updateBatch(options: UpdateBatchOptions): Promise<void>;
  /** Fetches existing rows by PK or matchBy keys (used by stateless skipExisting). */
  findExisting(options: FindExistingOptions): Promise<readonly Record<string, unknown>[]>;
}
