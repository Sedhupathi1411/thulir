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
import { getTableConfig as getPgTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as getSqliteTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';

export type DrizzleDialect = 'postgresql' | 'sqlite';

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
  /** Drizzle 0.x wraps array columns around their element column. */
  readonly baseColumn?: RawDrizzleColumn;
  /** Drizzle 1.x keeps the element column and counts array dimensions. */
  readonly dimensions?: number;
  readonly getSQLType?: () => string;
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
    config: {
      unique?: boolean;
      where?: unknown;
      columns?: readonly (RawDrizzleColumn | unknown)[];
    };
  }[];
  readonly checks?: readonly RawCheckConstraint[];
}

const DRIZZLE_SCHEMA = Symbol.for('drizzle:Schema');

/**
 * `users`, or `auth.users` for `pgSchema('auth').table('users', …)`. The schema is always included,
 * not only on a name clash, so adding a second `users` table later never changes existing data.
 */
export function getDrizzleTableName(table: Table): string {
  const schemaName = (table as unknown as Record<symbol, unknown>)[DRIZZLE_SCHEMA];
  const name = getTableName(table);
  return typeof schemaName === 'string' && schemaName ? `${schemaName}.${name}` : name;
}

function detectTableDialect(table: Table): DrizzleDialect {
  if (is(table, PgTable)) return 'postgresql';
  if (is(table, SQLiteTable)) return 'sqlite';
  throw new Error(
    `Table "${getTableName(table)}" is not a Postgres or SQLite table. Thulir does not support other databases yet.`,
  );
}

function readTableConfig(table: Table, dialect: DrizzleDialect): RawTableConfig {
  if (dialect === 'postgresql') {
    return getPgTableConfig(table as PgTable) as unknown as RawTableConfig;
  }
  return getSqliteTableConfig(table as SQLiteTable) as unknown as RawTableConfig;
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

const CHECK_EQ_STRING_PATTERN =
  /^[\s(]*(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*=\s*'((?:[^']|'')*)'[\s)]*$/i;

const CHECK_BETWEEN_PATTERN =
  /^[\s(]*(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?\s+BETWEEN\s+(-?\d+(?:\.\d+)?)\s+AND\s+(-?\d+(?:\.\d+)?)[\s)]*$/i;

const CHECK_NUMERIC_CMP_PATTERN =
  /^[\s(]*(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*(=|>=|>|<=|<)\s*(-?\d+(?:\.\d+)?)[\s)]*$/i;

const CHECK_JSON_TYPEOF_PATTERN =
  /^[\s(]*jsonb?_typeof\s*\(\s*(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*\)\s*=\s*'(array|object)'[\s)]*$/i;

interface ExtractedNumericBounds {
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
}

interface ExtractedCheckHints {
  readonly enums: ReadonlyMap<string, readonly string[]>;
  readonly numericBounds: ReadonlyMap<string, ExtractedNumericBounds>;
  readonly jsonShapes: ReadonlyMap<string, 'array' | 'object'>;
}

function serializeDrizzleSqlChunks(chunks: readonly unknown[] | undefined): string {
  if (!chunks) return '';
  let out = '';
  for (const chunk of chunks) {
    if (typeof chunk === 'string') {
      out += `'${chunk.replace(/'/g, "''")}'`;
    } else if (typeof chunk === 'number') {
      out += String(chunk);
    } else if (typeof chunk === 'object' && chunk !== null) {
      if ('encoder' in chunk && 'value' in chunk) {
        // A bound parameter: sql.param(x)
        out += serializeDrizzleSqlChunks([(chunk as { value: unknown }).value]);
      } else if ('value' in chunk && typeof (chunk as { value: unknown }).value === 'string') {
        // Drizzle 1.x keeps literal SQL text as a string, 0.x as an array of strings
        out += (chunk as { value: string }).value;
      } else if ('value' in chunk && Array.isArray((chunk as { value: unknown }).value)) {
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

function mergeNumericBound(
  map: Map<string, ExtractedNumericBounds>,
  colName: string,
  patch: ExtractedNumericBounds,
): void {
  const existing = map.get(colName) ?? {};
  if (patch.min !== undefined) {
    if (existing.min === undefined || patch.min > existing.min) {
      existing.min = patch.min;
      existing.exclusiveMin = patch.exclusiveMin;
    }
  }
  if (patch.max !== undefined) {
    if (existing.max === undefined || patch.max < existing.max) {
      existing.max = patch.max;
      existing.exclusiveMax = patch.exclusiveMax;
    }
  }
  map.set(colName, existing);
}

function extractCheckHints(checks: readonly RawCheckConstraint[] | undefined): ExtractedCheckHints {
  const enums = new Map<string, readonly string[]>();
  const numericBounds = new Map<string, ExtractedNumericBounds>();
  const jsonShapes = new Map<string, 'array' | 'object'>();
  if (!checks) return { enums, numericBounds, jsonShapes };

  for (const check of checks) {
    const sqlText = serializeDrizzleSqlChunks(check.value?.queryChunks).trim();

    const inMatch = CHECK_IN_ENUM_PATTERN.exec(sqlText);
    if (inMatch?.[1] && inMatch[2]) {
      const colName = inMatch[1];
      const variants: string[] = [];
      for (const item of inMatch[2].matchAll(/'((?:[^']|'')*)'/g)) {
        const rawVal = item[1];
        if (rawVal !== undefined) {
          variants.push(rawVal.replace(/''/g, "'"));
        }
      }
      if (variants.length > 0 && !enums.has(colName)) {
        enums.set(colName, variants);
      }
      continue;
    }

    const eqStrMatch = CHECK_EQ_STRING_PATTERN.exec(sqlText);
    if (eqStrMatch?.[1] && eqStrMatch[2] !== undefined) {
      if (!enums.has(eqStrMatch[1])) {
        enums.set(eqStrMatch[1], [eqStrMatch[2].replace(/''/g, "'")]);
      }
      continue;
    }

    const betweenMatch = CHECK_BETWEEN_PATTERN.exec(sqlText);
    if (betweenMatch?.[1] && betweenMatch[2] && betweenMatch[3]) {
      const min = Number(betweenMatch[2]);
      const max = Number(betweenMatch[3]);
      if (Number.isFinite(min) && Number.isFinite(max)) {
        mergeNumericBound(numericBounds, betweenMatch[1], { min, max });
      }
      continue;
    }

    const cmpMatch = CHECK_NUMERIC_CMP_PATTERN.exec(sqlText);
    if (cmpMatch?.[1] && cmpMatch[2] && cmpMatch[3]) {
      const colName = cmpMatch[1];
      const op = cmpMatch[2];
      const val = Number(cmpMatch[3]);
      if (Number.isFinite(val)) {
        if (op === '=') {
          mergeNumericBound(numericBounds, colName, { min: val, max: val });
        } else if (op === '>=') {
          mergeNumericBound(numericBounds, colName, { min: val });
        } else if (op === '>') {
          mergeNumericBound(numericBounds, colName, { min: val, exclusiveMin: true });
        } else if (op === '<=') {
          mergeNumericBound(numericBounds, colName, { max: val });
        } else if (op === '<') {
          mergeNumericBound(numericBounds, colName, { max: val, exclusiveMax: true });
        }
      }
      continue;
    }

    const jsonMatch = CHECK_JSON_TYPEOF_PATTERN.exec(sqlText);
    if (jsonMatch?.[1] && (jsonMatch[2] === 'array' || jsonMatch[2] === 'object')) {
      jsonShapes.set(jsonMatch[1], jsonMatch[2]);
    }
  }

  return { enums, numericBounds, jsonShapes };
}

function resolveNumericBoundsForKind(
  bounds: ExtractedNumericBounds | undefined,
  kind: 'integer' | 'decimal',
): { readonly min?: number; readonly max?: number } {
  if (!bounds) return {};
  const min =
    bounds.min !== undefined
      ? bounds.exclusiveMin
        ? kind === 'integer'
          ? Math.floor(bounds.min) + 1
          : bounds.min + 0.01
        : bounds.min
      : undefined;
  const max =
    bounds.max !== undefined
      ? bounds.exclusiveMax
        ? kind === 'integer'
          ? Math.ceil(bounds.max) - 1
          : bounds.max - 0.01
        : bounds.max
      : undefined;
  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
  };
}

function mapCustomSqlType(
  col: RawDrizzleColumn,
  bounds?: ExtractedNumericBounds,
  jsonShape?: 'array' | 'object',
): ColumnDataType | undefined {
  if (typeof col.getSQLType !== 'function') return undefined;
  let sqlType = '';
  try {
    sqlType = col.getSQLType().trim();
  } catch {
    return undefined;
  }
  if (!sqlType) return undefined;
  // A customType only says its size in the SQL type: `varchar(24)`, `numeric(4, 3)`
  const [size, scale] = (/\((\d+)(?:\s*,\s*(\d+))?\)/.exec(sqlType)?.slice(1) ?? []).map((n) =>
    n === undefined ? undefined : Number(n),
  );

  if (/^(bytea|blob|varbinary|binary)\b/i.test(sqlType)) {
    return { kind: 'binary' };
  }
  if (/^uuid\b/i.test(sqlType)) {
    return { kind: 'uuid' };
  }
  if (/^jsonb?\b/i.test(sqlType)) {
    const shape = jsonShape ?? (Array.isArray(col.default) ? 'array' : undefined);
    return { kind: 'json', ...(shape ? { shape } : {}) };
  }
  if (/^bool(ean)?\b/i.test(sqlType)) {
    return { kind: 'boolean' };
  }
  if (/^(text|citext|varchar|character\s+varying|char)\b/i.test(sqlType)) {
    return { kind: 'string', maxLength: col.length ?? size };
  }
  if (/^(tinyint|smallint|mediumint|int2|int4|int8|integer|int|bigint)\b/i.test(sqlType)) {
    return {
      kind: 'integer',
      bytes: inferIntegerBytes(sqlType),
      unsigned: col.unsigned,
      ...resolveNumericBoundsForKind(bounds, 'integer'),
    };
  }
  if (/^(numeric|decimal|real|double|float)/i.test(sqlType)) {
    return {
      kind: 'decimal',
      precision: col.precision ?? size,
      scale: col.scale ?? scale,
      ...resolveNumericBoundsForKind(bounds, 'decimal'),
    };
  }
  if (/^timestamp/i.test(sqlType)) {
    return { kind: 'datetime', timezone: col.withTimezone };
  }
  if (/^date\b/i.test(sqlType)) {
    return { kind: 'date' };
  }
  return undefined;
}

/** Drizzle 1.x writes `object date` or `string numeric` where 0.x wrote `date` or `string`. */
function normalizeDataType(dataType: string): string {
  const [type = '', constraint] = dataType.split(' ');
  return type === 'object' && constraint ? constraint : type;
}

/** Reads `vector(1536)` or `halfvec(1536)`, from Drizzle's own columns or a customType. */
function readVectorDimensions(col: RawDrizzleColumn): number | undefined {
  if (!/Vector$|Custom/i.test(col.columnType)) return undefined;
  try {
    const match = /^(?:vector|halfvec)\((\d+)\)$/i.exec(col.getSQLType?.().trim() ?? '');
    return match ? Number(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

function mapColumnDataType(
  col: RawDrizzleColumn,
  checkEnumVariants?: readonly string[],
  numericBounds?: ExtractedNumericBounds,
  jsonShape?: 'array' | 'object',
): ColumnDataType {
  // On 0.x vectors, `dimensions` is the vector's size; 1.x moved that to `length`
  const isSizeOfVector = /Vector$/i.test(col.columnType) && col.length === undefined;
  if (col.dimensions && !isSizeOfVector) {
    let element = mapColumnDataType(Object.create(col, { dimensions: { value: undefined } }));
    for (let i = 1; i < col.dimensions; i++) element = { kind: 'array', element };
    return { kind: 'array', element };
  }

  const vectorDimensions = readVectorDimensions(col);
  if (vectorDimensions) {
    return { kind: 'vector', dimensions: vectorDimensions };
  }

  if (col.enumValues && col.enumValues.length > 0) {
    return { kind: 'enum', variants: [...col.enumValues] };
  }

  if (checkEnumVariants && checkEnumVariants.length > 0) {
    return { kind: 'enum', variants: [...checkEnumVariants] };
  }

  const ct = col.columnType;
  const dt = normalizeDataType(col.dataType);

  if (dt === 'custom' || /Custom/i.test(ct)) {
    const mapped = mapCustomSqlType(col, numericBounds, jsonShape);
    if (mapped) return mapped;
  }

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
    const shape = jsonShape ?? (Array.isArray(col.default) ? 'array' : undefined);
    return { kind: 'json', ...(shape ? { shape } : {}) };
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
      ...resolveNumericBoundsForKind(numericBounds, 'decimal'),
    };
  }

  if (dt === 'number' || dt === 'bigint' || /Int|Serial/i.test(ct)) {
    return {
      kind: 'integer',
      bytes: inferIntegerBytes(ct),
      unsigned: col.unsigned,
      ...resolveNumericBoundsForKind(numericBounds, 'integer'),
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

/**
 * `documents.id varchar(255)` referenced by a `varchar(30)` column may only hold 30 characters in
 * practice, so the generated key has to fit the shortest column that points at it.
 */
function shortenReferencedKeys(tables: Map<string, TableMeta>): void {
  const maxLengthOf = (col: ColumnMeta | undefined): number =>
    col?.dataType.kind === 'string'
      ? (col.dataType.maxLength ?? Number.POSITIVE_INFINITY)
      : Number.POSITIVE_INFINITY;

  let changed = true;
  while (changed) {
    changed = false;
    for (const table of tables.values()) {
      for (const col of table.columns) {
        const target = col.foreignKey && tables.get(col.foreignKey.targetTable);
        const key = target?.columns.find((c) => c.name === col.foreignKey?.targetColumn);
        if (!target || key?.dataType.kind !== 'string' || maxLengthOf(col) >= maxLengthOf(key)) {
          continue;
        }
        const shorter: ColumnMeta = {
          ...key,
          dataType: { kind: 'string', maxLength: maxLengthOf(col) },
        };
        tables.set(target.name, {
          ...target,
          columns: target.columns.map((c) => (c === key ? shorter : c)),
        });
        changed = true;
      }
    }
  }
}

export function extractDrizzleSchema(schemaInput: DrizzleSchemaInput): ExtractedDrizzleSchema {
  const tablesByName = new Map<string, Table>();
  let detectedDialect: DrizzleDialect | undefined;

  for (const value of Object.values(schemaInput)) {
    if (!isTable(value)) continue;
    const tableName = getDrizzleTableName(value);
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
      const targetTable = getDrizzleTableName(ref.foreignTable);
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
    const expressionUniqueKeys: (readonly string[])[] = [];
    const partialIndexKeys: (readonly string[])[] = [];
    const fullKeys = new Set<string>();

    const recordUniqueColumns = (colNames: readonly string[]): void => {
      if (colNames.length === 1 && colNames[0]) {
        singleUniqueSqlCols.add(colNames[0]);
      } else if (colNames.length > 1) {
        compositeUniqueKeys.push(colNames);
      }
    };

    for (const uc of config.uniqueConstraints ?? []) {
      recordUniqueColumns(uc.columns.map((c) => c.name));
      fullKeys.add(uc.columns.map((c) => c.name).join());
    }
    for (const idx of config.indexes ?? []) {
      if (!idx.config.unique || !idx.config.columns) continue;
      const colNames = idx.config.columns
        .filter((c): c is RawDrizzleColumn => typeof c === 'object' && c !== null && 'name' in c)
        .map((c) => c.name);
      if (colNames.length === idx.config.columns.length) {
        recordUniqueColumns(colNames);
        if (idx.config.where) partialIndexKeys.push(colNames);
        else fullKeys.add(colNames.join());
      } else if (colNames.length > 0) {
        expressionUniqueKeys.push(colNames);
      }
    }

    const checkHints = extractCheckHints(config.checks);
    const checks = (config.checks ?? [])
      .map((check) => serializeDrizzleSqlChunks(check.value?.queryChunks).trim())
      .filter(Boolean);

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
        dataType: mapColumnDataType(
          col,
          checkHints.enums.get(col.name),
          checkHints.numericBounds.get(col.name),
          checkHints.jsonShapes.get(col.name),
        ),
        // The database makes every primary key column NOT NULL, also without `.notNull()`
        nullable: !col.notNull && !primaryKey && !compositePrimaryKey?.includes(col.name),
        primaryKey,
        unique,
        autoIncrement: isAutoIncrementColumn(col),
        hasDefault: Boolean(col.hasDefault) || isAutoIncrementColumn(col),
        ...(literalDefault !== undefined ? { defaultValue: literalDefault } : {}),
        ...(foreignKey ? { foreignKey } : {}),
      };
    });

    for (const col of config.columns) {
      if (col.primary || col.isUnique || pkColNames.has(col.name)) fullKeys.add(col.name);
    }
    const partialUniqueKeys = partialIndexKeys.filter((key) => !fullKeys.has(key.join()));

    const baseName = getTableName(table);
    tablesMeta.set(tableName, {
      name: tableName,
      ...(baseName !== tableName ? { baseName } : {}),
      columns,
      ...(compositePrimaryKey ? { compositePrimaryKey } : {}),
      ...(compositeUniqueKeys.length > 0 ? { compositeUniqueKeys } : {}),
      ...(expressionUniqueKeys.length > 0 ? { expressionUniqueKeys } : {}),
      ...(partialUniqueKeys.length > 0 ? { partialUniqueKeys } : {}),
      ...(compositeForeignKeys.length > 0 ? { compositeForeignKeys } : {}),
      ...(checks.length > 0 ? { checks } : {}),
    });
  }

  shortenReferencedKeys(tablesMeta);
  const schema: SchemaMeta = { tables: tablesMeta };
  return { dialect: detectedDialect, schema, tablesByName };
}
