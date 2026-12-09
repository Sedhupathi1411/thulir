import type { SchemaMeta } from '@thulir/core';
import type { Table } from 'drizzle-orm';

export type DrizzleDialect = 'postgresql' | 'mysql' | 'sqlite';

export type DrizzleSchemaInput = Readonly<Record<string, unknown>>;

export interface ExtractedDrizzleSchema {
  readonly dialect: DrizzleDialect;
  readonly schema: SchemaMeta;
  readonly tablesByName: ReadonlyMap<string, Table>;
}

export function getDrizzleTableName(_table: Table): string {
  throw new Error('Not implemented: getDrizzleTableName');
}

export function extractDrizzleSchema(_schema: DrizzleSchemaInput): ExtractedDrizzleSchema {
  throw new Error('Not implemented: extractDrizzleSchema');
}
