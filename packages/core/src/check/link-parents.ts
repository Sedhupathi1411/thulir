import { generateSqlFallback } from '../datagen/heuristics/fallback.ts';
import {
  type ColumnMeta,
  isForeignKeyColumn,
  type SchemaMeta,
  type TableMeta,
} from '../schema/types.ts';
import { createPrng, createReusableFaker, DEFAULT_REFERENCE_DATE } from '../seed/prng.ts';
import { type CheckExpr, columnsInCheck, parseCheck } from './parse.ts';
import { checkPasses, solveChecks } from './solve.ts';

/** Stands for the key of a parent row that will exist. */
const LINKED = 'linked';

type FindLinks = (
  table: TableMeta,
  overrides: Readonly<Record<string, unknown>>,
  canLink: (column: ColumnMeta) => boolean,
  isInherited?: (column: ColumnMeta) => boolean,
) => ReadonlySet<string>;

/**
 * Finds nullable foreign keys that must have a parent because a CHECK demands one, such as "owned by
 * a user or by an organization". Returns as few as possible: none for most tables.
 */
export function createCheckLinker(schema: SchemaMeta): FindLinks {
  const parsedByTable = new Map<TableMeta, readonly CheckExpr[]>();

  return (table, overrides, canLink, isInherited) => {
    if (!table.checks) return new Set();
    let checks = parsedByTable.get(table);
    if (!checks) {
      checks = table.checks.map(parseCheck).filter((c) => c !== undefined);
      parsedByTable.set(table, checks);
    }

    const mentioned = new Set<string>();
    for (const check of checks) columnsInCheck(check, mentioned);
    const columns = table.columns.filter((c) => mentioned.has(c.name));
    const overrideOf = (c: ColumnMeta): unknown => overrides[c.propertyName] ?? overrides[c.name];

    const candidates = columns
      .filter((c) => c.foreignKey && c.nullable && overrideOf(c) === undefined && canLink(c))
      .filter((c) => !isInherited?.(c) && !(c.propertyName in overrides || c.name in overrides))
      .filter((c) => {
        const target = c.foreignKey?.targetTable as string;
        return target !== table.name && schema.tables.has(target);
      })
      .slice(0, 8);
    if (candidates.length === 0) return new Set();

    const { faker, reset } = createReusableFaker();
    const sample = (column: ColumnMeta): unknown => {
      reset(1, DEFAULT_REFERENCE_DATE);
      return generateSqlFallback(column.dataType, {
        faker,
        now: DEFAULT_REFERENCE_DATE,
        row: {},
        table,
        column,
        attempt: 0,
      });
    };

    const row = new Map<string, unknown>();
    const free = new Map<string, ColumnMeta>();
    for (const column of columns) {
      const override = overrideOf(column);
      if (isForeignKeyColumn(table, column)) {
        const isLinked = override != null || !column.nullable || isInherited?.(column);
        row.set(column.name, isLinked ? LINKED : null);
      } else if (override !== undefined && typeof override !== 'function') {
        row.set(column.name, override);
      } else {
        row.set(column.name, sample(column));
        free.set(column.name, column);
      }
    }

    const isPossible = (links: readonly ColumnMeta[]): boolean => {
      const attempt = new Map(row);
      for (const column of links) attempt.set(column.name, LINKED);
      const solutions = solveChecks(checks, attempt, {
        freeColumn: (name) => free.get(name),
        fresh: sample,
        prng: createPrng(1),
      });
      return !solutions.next().done;
    };

    if (checks.every((check) => checkPasses(check, row) !== false) || isPossible([])) {
      return new Set();
    }
    for (const links of smallestSubsets(candidates, 3)) {
      if (isPossible(links)) return new Set(links.map((c) => c.name));
    }
    return new Set();
  };
}

function* smallestSubsets<T>(items: readonly T[], maxSize: number): Generator<readonly T[]> {
  function* pick(size: number, from: number): Generator<readonly T[]> {
    if (size === 0) {
      yield [];
      return;
    }
    for (let i = from; i <= items.length - size; i++) {
      for (const rest of pick(size - 1, i + 1)) yield [items[i] as T, ...rest];
    }
  }
  for (let size = 1; size <= Math.min(maxSize, items.length); size++) yield* pick(size, 0);
}
