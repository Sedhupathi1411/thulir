import type { OrmAdapter } from '@thulir/core';
import type { DrizzleSchemaInput } from './extract/index.ts';

export interface DrizzleDbLimits {
  /** Maximum bound parameters per SQL statement (e.g. 100 for Cloudflare D1, 65535 for Postgres). */
  readonly maxParams?: number;
  /** Maximum rows per INSERT/UPSERT chunk. */
  readonly batchSize?: number;
}

export function createDrizzleAdapter(
  _db: unknown,
  _schema: DrizzleSchemaInput,
  _limits?: DrizzleDbLimits,
): OrmAdapter {
  throw new Error('Not implemented: createDrizzleAdapter');
}
