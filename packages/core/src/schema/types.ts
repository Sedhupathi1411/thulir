export type ColumnDataType =
  | { kind: 'integer'; bytes?: number; unsigned?: boolean; min?: number; max?: number }
  | {
      kind: 'decimal';
      precision?: number;
      scale?: number;
      asString?: boolean;
      min?: number;
      max?: number;
    }
  | { kind: 'string'; maxLength?: number }
  | { kind: 'boolean' }
  | { kind: 'uuid' }
  | { kind: 'date' }
  | { kind: 'time' }
  | { kind: 'datetime'; timezone?: boolean }
  | { kind: 'enum'; variants: readonly string[] }
  | { kind: 'array'; element: ColumnDataType }
  /** pgvector `vector` or `halfvec`: exactly `dimensions` numbers. */
  | { kind: 'vector'; dimensions: number }
  | { kind: 'json'; shape?: 'array' | 'object' }
  | { kind: 'binary' }
  | { kind: 'unknown'; nativeType: string };

export interface ForeignKeyMeta {
  readonly targetTable: string;
  readonly targetColumn: string;
}

export interface ColumnMeta {
  readonly name: string;
  readonly propertyName: string;
  readonly dataType: ColumnDataType;
  readonly nullable: boolean;
  readonly primaryKey: boolean;
  readonly unique: boolean;
  readonly autoIncrement: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: string | number | boolean;
  readonly foreignKey?: ForeignKeyMeta;
}

export interface CompositeForeignKeyMeta {
  readonly columns: readonly string[];
  readonly targetTable: string;
  readonly targetColumns: readonly string[];
}

export interface TableMeta {
  /** Unique key of the table: `users`, or `auth.users` when it lives in a named Postgres schema. */
  readonly name: string;
  /** Name without the Postgres schema, when that differs from `name`. */
  readonly baseName?: string;
  readonly columns: readonly ColumnMeta[];
  readonly compositePrimaryKey?: readonly string[];
  readonly compositeUniqueKeys?: readonly (readonly string[])[];
  /**
   * Plain columns of unique indexes that also contain an expression. Rows that differ here always
   * satisfy the index, but the columns alone cannot be a conflict target.
   */
  readonly expressionUniqueKeys?: readonly (readonly string[])[];
  /** Keys above, also single columns, that only count for rows matching a partial index. */
  readonly partialUniqueKeys?: readonly (readonly string[])[];
  readonly compositeForeignKeys?: readonly CompositeForeignKeyMeta[];
  /** SQL text of the CHECK constraints. */
  readonly checks?: readonly string[];
}

/** Whether the column points at another table, on its own or within a composite foreign key. */
export function isForeignKeyColumn(table: TableMeta, column: ColumnMeta): boolean {
  return (
    column.foreignKey !== undefined ||
    (table.compositeForeignKeys ?? []).some(
      (cfk) => cfk.columns.includes(column.name) || cfk.columns.includes(column.propertyName),
    )
  );
}

export interface SchemaMeta {
  readonly tables: ReadonlyMap<string, TableMeta>;
}
