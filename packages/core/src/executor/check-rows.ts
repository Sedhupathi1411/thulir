import type { ExpandedPlan, ExpandedRowSpec, ValidationIssue } from '../graph/types.ts';
import type { ColumnMeta, SchemaMeta, TableMeta } from '../schema/types.ts';

export interface CheckRowsInput {
  readonly schema: SchemaMeta;
  readonly expanded: ExpandedPlan;
  readonly valuesByRowId: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** Cells that only get their value once the database has assigned an id. */
  readonly deferredCells: readonly { readonly rowId: string; readonly columnName: string }[];
  /** `skipExisting` leaves out rows that collide, so there a repeated value is not an error. */
  readonly allowDuplicates: boolean;
}

function show(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/** Each key as columns, without those a partial index covers: only the database can judge them. */
function fullUniqueKeys(table: TableMeta): readonly (readonly ColumnMeta[])[] {
  const partial = new Set((table.partialUniqueKeys ?? []).map((key) => key.join()));
  const keys = [
    ...table.columns.filter((c) => c.unique || c.primaryKey).map((c) => [c.name]),
    ...(table.compositeUniqueKeys ?? []),
    ...(table.compositePrimaryKey ? [table.compositePrimaryKey] : []),
  ];
  return keys
    .filter((key) => !partial.has(key.join()))
    .map((key) => key.flatMap((name) => table.columns.find((c) => c.name === name) ?? []));
}

/**
 * Finds rows the database is certain to reject, so a dry run reports them. The database stays the
 * judge of a real run.
 */
export function checkRows(input: CheckRowsInput): readonly ValidationIssue[] {
  const { schema, expanded, valuesByRowId } = input;
  const deferred = new Set(input.deferredCells.map((c) => `${c.rowId}::${c.columnName}`));
  const issues = new Map<string, ValidationIssue>();
  const report = (code: ValidationIssue['code'], subject: string, message: string): void => {
    const key = `${code}:${subject}`;
    if (!issues.has(key)) issues.set(key, { severity: 'error', code, message });
  };

  /** Undefined when the value is null or not known yet. */
  const identify = (row: ExpandedRowSpec, column: ColumnMeta): [string, string] | undefined => {
    const edge = row.edges.find(
      (e) => e.fkColumn === column.propertyName || e.fkColumn === column.name,
    );
    if (edge) return [`row:${edge.targetRowId}`, `the same ${edge.targetTable} row`];
    if (isDeferred(row, column)) return undefined;
    const value = valuesByRowId.get(row.rowId)?.[column.propertyName];
    if (value === null || value === undefined) return undefined;
    const id = value instanceof Date ? value.getTime() : value;
    return [`${typeof value}:${String(id)}`, show(value)];
  };
  const isDeferred = (row: ExpandedRowSpec, column: ColumnMeta): boolean =>
    deferred.has(`${row.rowId}::${column.name}`) ||
    deferred.has(`${row.rowId}::${column.propertyName}`);

  for (const batch of expanded.batches) {
    const table = schema.tables.get(batch.tableName);
    if (!table) continue;

    const required = table.columns.filter((c) => !c.nullable && !c.autoIncrement);
    for (const row of batch.rows) {
      for (const column of required) {
        if (valuesByRowId.get(row.rowId)?.[column.propertyName] !== null) continue;
        if (isDeferred(row, column) || row.edges.some((e) => e.fkColumn === column.propertyName)) {
          continue;
        }
        const name = `${table.name}.${column.propertyName}`;
        report('NULL_IN_REQUIRED_COLUMN', name, `"${name}" is required, but would be null`);
      }
    }

    if (input.allowDuplicates) continue;
    for (const key of fullUniqueKeys(table)) {
      const seen = new Set<string>();
      for (const row of batch.rows) {
        // An upsert that repeats a key updates the row instead
        if (row.kind === 'upsert' || row.kind === 'upsertMany') continue;
        const parts = key.map((column) => identify(row, column));
        if (parts.some((p) => p === undefined)) continue;
        const signature = JSON.stringify(parts.map((p) => p?.[0]));
        if (seen.has(signature)) {
          const name = `${table.name}.${key.map((c) => c.propertyName).join(' + ')}`;
          const links = key.every((c) => row.edges.some((e) => e.fkColumn === c.propertyName));
          const hint =
            links && key.length === 2
              ? '. To link rows at random without repeating a pair, use plan.connect(joinTable, left, right)'
              : '';
          report(
            'DUPLICATE_VALUE',
            name,
            `"${name}" must be unique, but more than one row would have ${parts.map((p) => p?.[1]).join(' + ')}${hint}`,
          );
          break;
        }
        seen.add(signature);
      }
    }
  }
  return [...issues.values()];
}
