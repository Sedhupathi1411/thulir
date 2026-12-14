import type {
  ColumnDataType,
  ColumnMeta,
  CompositeForeignKeyMeta,
  ForeignKeyMeta,
  SchemaMeta,
  TableMeta,
} from '@thulir/core';
import {
  type AnyColumn,
  getTableColumns,
  getTableName,
  is,
  isTable,
  type Table,
} from 'drizzle-orm';
import { getTableConfig as getMySqlTableConfig, MySqlTable } from 'drizzle-orm/mysql-core';
import { getTableConfig as getPgTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as getSqliteTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';

export type DrizzleDialect = 'postgresql' | 'mysql' | 'sqlite';

export type DrizzleSchemaInput = Readonly<Record<string, unknown>>;

export interface ExtractedDrizzleSchema {
  readonly dialect: DrizzleDialect;
  readonly schema: SchemaMeta;
  readonly tablesByName: ReadonlyMap<string, Table>;
}

interface RawDrizzleColumn {
  readonly name: string;
  readonly dataType: string;
  readonly columnType: string;
  readonly primary?: boolean;
  readonly notNull?: boolean;
  readonly isUnique?: boolean;
  readonly hasDefault?: boolean;
  readonly default?: unknown;
  readonly autoIncrement?: boolean;
  readonly generatedIdentity?: unknown;
  readonly enumValues?: readonly string[];
  readonly length?: number;
  readonly precision?: number;
  readonly scale?: number;
  readonly withTimezone?: boolean;
  readonly unsigned?: boolean;
  readonly baseColumn?: RawDrizzleColumn;
}

interface RawForeignKeyRef {
  readonly columns: readonly RawDrizzleColumn[];
  readonly foreignTable: Table;
  readonly foreignColumns: readonly RawDrizzleColumn[];
}

interface RawCheckConstraint {
  readonly name?: string;
  readonly value?: {
    readonly queryChunks?: readonly unknown[];
  };
}

interface RawTableConfig {
  readonly columns: readonly AnyColumn[];
  readonly foreignKeys: readonly { reference(): RawForeignKeyRef }[];
  readonly primaryKeys: readonly { columns: readonly RawDrizzleColumn[] }[];
  readonly uniqueConstraints?: readonly { columns: readonly RawDrizzleColumn[] }[];
  readonly indexes?: readonly {
    config: { unique?: boolean; columns?: readonly (RawDrizzleColumn | unknown)[] };
  }[];
  readonly checks?: readonly RawCheckConstraint[];
}

export function getDrizzleTableName(table: Table): string {
  return getTableName(table);
}

function detectTableDialect(table: Table): DrizzleDialect {
  if (is(table, PgTable)) return 'postgresql';
  if (is(table, SQLiteTable)) return 'sqlite';
  if (is(table, MySqlTable)) return 'mysql';
  throw new Error(`Unsupported Drizzle table dialect for table "${getTableName(table)}"`);
}

function readTableConfig(table: Table, dialect: DrizzleDialect): RawTableConfig {
  if (dialect === 'postgresql') {
    return getPgTableConfig(table as PgTable) as unknown as RawTableConfig;
  }
  if (dialect === 'sqlite') {
    return getSqliteTableConfig(table as SQLiteTable) as unknown as RawTableConfig;
  }
  return getMySqlTableConfig(table as MySqlTable) as unknown as RawTableConfig;
}

function inferIntegerBytes(columnType: string): number | undefined {
  if (/TinyInt/i.test(columnType)) return 1;
  if (/SmallInt|SmallSerial/i.test(columnType)) return 2;
  if (/MediumInt/i.test(columnType)) return 3;
  if (/BigInt|BigSerial/i.test(columnType)) return 8;
  return 4;
}

const CHECK_IN_ENUM_PATTERN =
  /^[\s(]*(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?\s+IN\s*\(\s*('(?:[^']|'')*'(?:\s*,\s*'(?:[^']|'')*')*)\s*\)[\s)]*$/i;

function serializeDrizzleSqlChunks(chunks: readonly unknown[] | undefined): string {
  if (!chunks) return '';
  let out = '';
  for (const chunk of chunks) {
    if (typeof chunk === 'string') {
      out += `'${chunk.replace(/'/g, "''")}'`;
    } else if (typeof chunk === 'number') {
      out += String(chunk);
    } else if (typeof chunk === 'object' && chunk !== null) {
      if ('value' in chunk && Array.isArray((chunk as { value: unknown }).value)) {
        out += (chunk as { value: readonly unknown[] }).value.map(String).join('');
      } else if (
        'queryChunks' in chunk &&
        Array.isArray((chunk as { queryChunks: unknown }).queryChunks)
      ) {
        out += serializeDrizzleSqlChunks(
          (chunk as { queryChunks: readonly unknown[] }).queryChunks,
        );
      } else if ('name' in chunk && typeof (chunk as { name: unknown }).name === 'string') {
        out += `"${(chunk as { name: string }).name}"`;
      }
    }
  }
  return out;
}

function extractCheckEnums(
  checks: readonly RawCheckConstraint[] | undefined,
): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, readonly string[]>();
  if (!checks) return result;

  for (const check of checks) {
    const sqlText = serializeDrizzleSqlChunks(check.value?.queryChunks).trim();
    const match = CHECK_IN_ENUM_PATTERN.exec(sqlText);
    if (!match) continue;
    const colName = match[1];
    const literalList = match[2];
    if (!colName || !literalList) continue;

    const variants: string[] = [];
    for (const item of literalList.matchAll(/'((?:[^']|'')*)'/g)) {
      const rawVal = item[1];
      if (rawVal !== undefined) {
        variants.push(rawVal.replace(/''/g, "'"));
      }
    }
    if (variants.length > 0 && !result.has(colName)) {
      result.set(colName, variants);
    }
  }

  return result;
}

function mapColumnDataType(
  col: RawDrizzleColumn,
  checkEnumVariants?: readonly string[],
): ColumnDataType {
  if (col.enumValues && col.enumValues.length > 0) {
    return { kind: 'enum', variants: [...col.enumValues] };
  }

  if (checkEnumVariants && checkEnumVariants.length > 0) {
    return { kind: 'enum', variants: [...checkEnumVariants] };
  }

  const ct = col.columnType;
  const dt = col.dataType;

  if (dt === 'array' || /Array/i.test(ct)) {
    const element: ColumnDataType = col.baseColumn
      ? mapColumnDataType(col.baseColumn)
      : { kind: 'string' };
    return { kind: 'array', element };
  }

  if (/UUID/i.test(ct)) {
    return { kind: 'uuid' };
  }

  if (dt === 'boolean' || /Boolean/i.test(ct)) {
    return { kind: 'boolean' };
  }

  if (dt === 'json' || /Json/i.test(ct)) {
    return { kind: 'json' };
  }

  if (dt === 'buffer' || /Blob|Bytea|Binary|VarBinary/i.test(ct)) {
    return { kind: 'binary' };
  }

  if (dt === 'date' || /Timestamp|DateTime/i.test(ct)) {
    return { kind: 'datetime', timezone: col.withTimezone };
  }

  if (/Date(?:String)?$/i.test(ct)) {
    return { kind: 'date' };
  }

  if (/Time$/i.test(ct)) {
    return { kind: 'time' };
  }

  if (/Real|Double|Float|Numeric|Decimal/i.test(ct)) {
    return {
      kind: 'decimal',
      precision: col.precision,
      scale: col.scale,
      ...(dt === 'string' ? { asString: true } : {}),
    };
  }

  if (dt === 'number' || dt === 'bigint' || /Int|Serial/i.test(ct)) {
    return {
      kind: 'integer',
      bytes: inferIntegerBytes(ct),
      unsigned: col.unsigned,
    };
  }

  if (dt === 'string' || /Text|Char|Varchar|String/i.test(ct)) {
    return { kind: 'string', maxLength: col.length };
  }

  return { kind: 'unknown', nativeType: ct || dt };
}

function isAutoIncrementColumn(col: RawDrizzleColumn): boolean {
  return (
    Boolean(col.autoIncrement) || Boolean(col.generatedIdentity) || /Serial/i.test(col.columnType)
  );
}

export function extractDrizzleSchema(schemaInput: DrizzleSchemaInput): ExtractedDrizzleSchema {
  const tablesByName = new Map<string, Table>();
  let detectedDialect: DrizzleDialect | undefined;

  for (const value of Object.values(schemaInput)) {
    if (!isTable(value)) continue;
    const tableName = getTableName(value);
    const dialect = detectTableDialect(value);
    if (detectedDialect && detectedDialect !== dialect) {
      throw new Error(
        `Mixed Drizzle dialects in schema: found both "${detectedDialect}" and "${dialect}" (table "${tableName}")`,
      );
    }
    detectedDialect = dialect;
    tablesByName.set(tableName, value);
  }

  if (!detectedDialect || tablesByName.size === 0) {
    throw new Error('No Drizzle tables found in schema input');
  }

  const tablesMeta = new Map<string, TableMeta>();

  for (const [tableName, table] of tablesByName) {
    const config = readTableConfig(table, detectedDialect);
    const columnsRecord = getTableColumns(table);

    // Map SQL column name -> Drizzle JS property name
    const propertyNameBySqlName = new Map<string, string>();
    for (const [propName, colObj] of Object.entries(columnsRecord)) {
      propertyNameBySqlName.set(colObj.name, propName);
    }

    // Collect single-column and composite foreign keys
    const singleFkBySqlCol = new Map<string, ForeignKeyMeta>();
    const compositeForeignKeys: CompositeForeignKeyMeta[] = [];

    for (const fk of config.foreignKeys) {
      const ref = fk.reference();
      const targetTable = getTableName(ref.foreignTable);
      if (ref.columns.length === 1 && ref.foreignColumns.length === 1) {
        const srcCol = ref.columns[0];
        const dstCol = ref.foreignColumns[0];
        if (srcCol && dstCol) {
          singleFkBySqlCol.set(srcCol.name, {
            targetTable,
            targetColumn: dstCol.name,
          });
        }
      } else if (ref.columns.length > 1) {
        compositeForeignKeys.push({
          columns: ref.columns.map((c) => c.name),
          targetTable,
          targetColumns: ref.foreignColumns.map((c) => c.name),
        });
      }
    }

    // Composite primary keys
    let compositePrimaryKey: readonly string[] | undefined;
    const pkColNames = new Set<string>();
    for (const pk of config.primaryKeys) {
      const cols = pk.columns.map((c) => c.name);
      if (cols.length > 1) {
        compositePrimaryKey = cols;
      } else if (cols.length === 1 && cols[0]) {
        pkColNames.add(cols[0]);
      }
    }

    // Unique constraints & unique indexes
    const singleUniqueSqlCols = new Set<string>();
    const compositeUniqueKeys: (readonly string[])[] = [];

    const recordUniqueColumns = (colNames: readonly string[]): void => {
      if (colNames.length === 1 && colNames[0]) {
        singleUniqueSqlCols.add(colNames[0]);
      } else if (colNames.length > 1) {
        compositeUniqueKeys.push(colNames);
      }
    };

    for (const uc of config.uniqueConstraints ?? []) {
      recordUniqueColumns(uc.columns.map((c) => c.name));
    }
    for (const idx of config.indexes ?? []) {
      if (!idx.config.unique || !idx.config.columns) continue;
      const colNames = idx.config.columns
        .filter((c): c is RawDrizzleColumn => typeof c === 'object' && c !== null && 'name' in c)
        .map((c) => c.name);
      if (colNames.length === idx.config.columns.length) {
        recordUniqueColumns(colNames);
      }
    }

    const checkEnumsBySqlCol = extractCheckEnums(config.checks);

    const columns: ColumnMeta[] = config.columns.map((rawCol) => {
      const col = rawCol as unknown as RawDrizzleColumn;
      const propertyName = propertyNameBySqlName.get(col.name) ?? col.name;
      const primaryKey = Boolean(col.primary) || pkColNames.has(col.name);
      const unique = Boolean(col.isUnique) || primaryKey || singleUniqueSqlCols.has(col.name);
      const foreignKey = singleFkBySqlCol.get(col.name);
      const literalDefault =
        typeof col.default === 'string' ||
        typeof col.default === 'number' ||
        typeof col.default === 'boolean'
          ? col.default
          : undefined;

      return {
        name: col.name,
        propertyName,
        dataType: mapColumnDataType(col, checkEnumsBySqlCol.get(col.name)),
        nullable: !col.notNull && !primaryKey,
        primaryKey,
        unique,
        autoIncrement: isAutoIncrementColumn(col),
        hasDefault: Boolean(col.hasDefault) || isAutoIncrementColumn(col),
        ...(literalDefault !== undefined ? { defaultValue: literalDefault } : {}),
        ...(foreignKey ? { foreignKey } : {}),
      };
    });

    tablesMeta.set(tableName, {
      name: tableName,
      columns,
      ...(compositePrimaryKey ? { compositePrimaryKey } : {}),
      ...(compositeUniqueKeys.length > 0 ? { compositeUniqueKeys } : {}),
      ...(compositeForeignKeys.length > 0 ? { compositeForeignKeys } : {}),
    });
  }

  const schema: SchemaMeta = { tables: tablesMeta };
  return { dialect: detectedDialect, schema, tablesByName };
}
