import type { ColumnMeta } from '../schema/types.ts';
import type { Prng } from '../seed/prng.ts';
import { asBoolean, type CheckRow, evaluateCheck, toRegExp, UnsupportedCheck } from './evaluate.ts';
import { type CheckExpr, type CompareOp, columnsInCheck } from './parse.ts';
import { textFromPattern } from './text-from-pattern.ts';

export interface SolveContext {
  /** The column, when Thulir chose its value and may change it. */
  freeColumn(name: string): ColumnMeta | undefined;
  /** A new, realistic, non-null value. */
  fresh(column: ColumnMeta, attempt: number): unknown;
  readonly prng: Prng;
}

/** Bounds the search on contradictory or very large constraints. */
const MAX_STEPS = 4000;
const HOUR = 3_600_000;

const INVERSE: Readonly<Record<CompareOp, CompareOp>> = {
  '=': '<>',
  '<>': '=',
  '<': '>=',
  '>=': '<',
  '>': '<=',
  '<=': '>',
};
const MIRROR: Readonly<Record<CompareOp, CompareOp>> = {
  '=': '=',
  '<>': '<>',
  '<': '>',
  '>': '<',
  '<=': '>=',
  '>=': '<=',
};
const JSON_SAMPLES: Readonly<Record<string, unknown>> = {
  object: {},
  array: [],
  string: 'value',
  number: 1,
  boolean: true,
};

class SearchLimit extends Error {}

/** Whether the database would accept the row. Undefined when Thulir cannot tell. */
export function checkPasses(expr: CheckExpr, row: CheckRow): boolean | undefined {
  try {
    return asBoolean(evaluateCheck(expr, row)) !== false;
  } catch (err) {
    if (err instanceof UnsupportedCheck) return undefined;
    throw err;
  }
}

/**
 * Yields rows that pass every check, changing as little as possible of the given one. Like the
 * database, a check whose result is unknown (null) passes.
 */
export function* solveChecks(
  checks: readonly CheckExpr[],
  row: CheckRow,
  ctx: SolveContext,
): Generator<CheckRow> {
  // First every check, since a part Thulir cannot evaluate may be avoidable: `x IS NULL OR …`.
  // Then only those it can.
  const readable = checks.filter((check) => checkPasses(check, row) !== undefined);
  for (const items of readable.length < checks.length ? [checks, readable] : [checks]) {
    try {
      yield* new Search(ctx).satisfy({ kind: 'and', items }, true, row);
    } catch (err) {
      if (!(err instanceof SearchLimit)) throw err;
    }
  }
}

class Search {
  private readonly ctx: SolveContext;
  private steps = 0;

  constructor(ctx: SolveContext) {
    this.ctx = ctx;
  }

  /** `want` true means "not false" and `want` false means "not true", which NOT swaps. */
  private holds(expr: CheckExpr, want: boolean, row: CheckRow): boolean {
    try {
      return asBoolean(evaluateCheck(expr, row)) !== !want;
    } catch (err) {
      if (err instanceof UnsupportedCheck) return false;
      throw err;
    }
  }

  *satisfy(expr: CheckExpr, want: boolean, row: CheckRow): Generator<CheckRow> {
    if (++this.steps > MAX_STEPS) throw new SearchLimit();
    if (this.holds(expr, want, row)) yield row;

    if (expr.kind === 'not') {
      yield* this.satisfy(expr.expr, !want, row);
    } else if (expr.kind === 'and' || expr.kind === 'or') {
      if ((expr.kind === 'and') === want) {
        yield* this.satisfyAll(expr.items, want, row, 0);
      } else {
        for (const item of this.inPreferredOrder(expr.items)) {
          yield* this.satisfy(item, want, row);
        }
      }
    } else if (expr.kind === 'case') {
      const earlier: CheckExpr[] = [];
      for (const { when, result } of [
        ...expr.whens,
        { when: { kind: 'literal', value: true } as const, result: expr.otherwise },
      ]) {
        const outcome: CheckExpr = want ? result : { kind: 'not', expr: result };
        yield* this.satisfy({ kind: 'and', items: [...earlier, when, outcome] }, true, row);
        earlier.push({ kind: 'not', expr: when });
      }
    } else {
      for (const candidate of this.changes(expr, want, row)) {
        if (++this.steps > MAX_STEPS) throw new SearchLimit();
        if (this.holds(expr, want, candidate)) yield candidate;
      }
    }
  }

  private *satisfyAll(
    items: readonly CheckExpr[],
    want: boolean,
    row: CheckRow,
    index: number,
  ): Generator<CheckRow> {
    const item = items[index];
    if (!item) {
      if (items.every((i) => this.holds(i, want, row))) {
        yield row;
        return;
      }
      // A later item undid an earlier one, so repair again from here
      if (++this.steps > MAX_STEPS) throw new SearchLimit();
      return;
    }
    for (const next of this.satisfy(item, want, row)) {
      yield* this.satisfyAll(items, want, next, index + 1);
    }
  }

  /** Varies which branch rows take, but empties a column only when nothing else works. */
  private inPreferredOrder(items: readonly CheckExpr[]): readonly CheckExpr[] {
    if (items.length === 0) return items;
    const start = this.ctx.prng.int(0, items.length - 1);
    const rotated = [...items.slice(start), ...items.slice(0, start)];
    const emptiesColumn = (e: CheckExpr): boolean => e.kind === 'isNull';
    return [...rotated.filter((e) => !emptiesColumn(e)), ...rotated.filter(emptiesColumn)];
  }

  private *changes(expr: CheckExpr, want: boolean, row: CheckRow): Generator<CheckRow> {
    for (const [name, value] of this.proposals(expr, want, row)) {
      const column = this.ctx.freeColumn(name);
      if (!column) continue;
      const fitted = fitToColumn(column, value);
      if (fitted !== undefined) yield new Map(row).set(name, fitted);
    }
    yield* this.combinations(expr, row);
  }

  private *proposals(
    expr: CheckExpr,
    want: boolean,
    row: CheckRow,
  ): Generator<readonly [string, unknown]> {
    switch (expr.kind) {
      case 'column':
        yield [expr.name, want];
        return;
      case 'isBoolean':
        if (expr.expr.kind === 'column') yield [expr.expr.name, expr.value === want];
        return;
      case 'isNull':
        if (expr.expr.kind === 'column') {
          if (want) yield [expr.expr.name, null];
          else yield* this.freshValues(expr.expr.name);
        }
        return;
      case 'in':
        if (want) {
          for (const item of this.inPreferredOrder(expr.items)) {
            yield* this.compareProposals('=', expr.expr, item, row);
          }
        } else {
          const name = innerColumn(expr.expr);
          if (name) yield* this.freshValues(name);
        }
        return;
      case 'contains': {
        const name = innerColumn(expr.expr);
        const list = innerColumn(expr.array);
        const items = list === undefined ? undefined : row.get(list);
        if (!want || !name || !list) return;
        if (Array.isArray(items)) {
          for (const item of items) yield [name, item];
          const value = row.get(name);
          if (value !== null) yield [list, [...items, value]];
        }
        return;
      }
      case 'match': {
        const name = innerColumn(expr.expr);
        if (!name) return;
        if (!want) {
          yield* this.freshValues(name);
          return;
        }
        yield* this.textProposals(name, expr.pattern, expr.ignoreCase, row);
        return;
      }
      case 'compare':
      case 'same': {
        const base = expr.kind === 'same' ? '=' : expr.op;
        const op = want ? base : INVERSE[base];
        yield* this.compareProposals(op, expr.left, expr.right, row);
        yield* this.compareProposals(MIRROR[op], expr.right, expr.left, row);
        return;
      }
      default:
        return;
    }
  }

  /** Values for the column inside `target` that make `target op other` true. */
  private *compareProposals(
    op: CompareOp,
    target: CheckExpr,
    other: CheckExpr,
    row: CheckRow,
  ): Generator<readonly [string, unknown]> {
    const name = innerColumn(target);
    const column = name === undefined ? undefined : this.ctx.freeColumn(name);
    if (!name || !column) return;
    let bound: unknown;
    try {
      bound = evaluateCheck(other, row);
    } catch (err) {
      if (err instanceof UnsupportedCheck) return;
      throw err;
    }
    if (bound === null) {
      if (op === '=') yield [name, null];
      return;
    }

    if (target.kind === 'call' && /length$|^cardinality$/.test(target.name)) {
      for (const size of this.numbersFor(op, Number(bound), 1)) {
        if (size >= 0) yield [name, this.resize(column, row.get(name), size)];
      }
      return;
    }
    if (target.kind === 'call' && /_typeof$/.test(target.name)) {
      if (op === '=') yield [name, JSON_SAMPLES[String(bound)]];
      return;
    }

    if (op === '=') yield [name, bound];
    else if (op === '<>') yield* this.freshValues(name);
    else if (bound instanceof Date) {
      for (const n of this.numbersFor(op, bound.getTime(), HOUR)) yield [name, new Date(n)];
    } else if (
      typeof bound === 'number' ||
      typeof bound === 'bigint' ||
      !Number.isNaN(Number(bound))
    ) {
      const step = column.dataType.kind === 'decimal' ? 10 ** -(column.dataType.scale ?? 2) : 1;
      for (const n of this.numbersFor(op, Number(bound), step)) yield [name, n];
    }
  }

  private numbersFor(op: CompareOp, bound: number, step: number): number[] {
    const offset = this.ctx.prng.int(1, 20) * step;
    switch (op) {
      case '=':
        return [bound];
      case '<>':
        return [bound + step, bound - step];
      case '>':
      case '>=':
        return [bound + offset, bound + step, bound];
      case '<':
      case '<=':
        return [bound - offset, bound - step, bound].filter((n) => n >= 0 || bound <= 0);
    }
  }

  private resize(column: ColumnMeta, current: unknown, size: number): unknown {
    const value = current ?? this.ctx.fresh(column, 1);
    if (value instanceof Uint8Array) {
      return Uint8Array.from({ length: size }, (_, i) => value[i] ?? this.ctx.prng.int(0, 255));
    }
    if (Array.isArray(value)) {
      const items = value.slice(0, size);
      for (let attempt = 1; items.length < size && attempt < size * 4; attempt++) {
        const more = this.ctx.fresh(column, attempt);
        items.push(...(Array.isArray(more) && more.length > 0 ? more.slice(0, 1) : [{}]));
      }
      return items;
    }
    // Hexadecimal padding suits hashes and tokens, the usual reason for a fixed length
    let text = String(value).slice(0, size).trim();
    while (text.length < size) text += this.ctx.prng.int(0, 15).toString(16);
    return text;
  }

  private *textProposals(
    name: string,
    pattern: string,
    ignoreCase: boolean,
    row: CheckRow,
  ): Generator<readonly [string, unknown]> {
    const column = this.ctx.freeColumn(name);
    if (!column) return;
    // Prefer the realistic value in another spelling: 'US', 'summer-sale', 'SUMMER-SALE'
    for (const value of [row.get(name), this.ctx.fresh(column, 1)]) {
      if (typeof value !== 'string') continue;
      const words = value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      const spellings = [value.toLowerCase(), words.join('-'), words.join('_'), words.join('')];
      for (const text of spellings) {
        yield [name, text];
        yield [name, text.toUpperCase()];
      }
    }
    const regExp = toRegExp(pattern, ignoreCase);
    for (let i = 0; i < 4; i++) yield [name, textFromPattern(regExp, this.ctx.prng)];
  }

  private *freshValues(name: string): Generator<readonly [string, unknown]> {
    const column = this.ctx.freeColumn(name);
    if (!column) return;
    yield* this.ctx.prng
      .sampleDistinct(knownValues(column), knownValues(column).length)
      .map((value) => [name, value] as const);
    for (let attempt = 1; attempt <= 4; attempt++) yield [name, this.ctx.fresh(column, attempt)];
  }

  /**
   * Fallback for expressions that count or compare conditions, such as `num_nonnulls(a, b) = 1` or
   * `(a IS NULL) = (b IS NULL)`: tries filling and emptying columns, fewest changes first.
   */
  private *combinations(expr: CheckExpr, row: CheckRow): Generator<CheckRow> {
    const columns = Array.from(columnsInCheck(expr))
      .map((name) => this.ctx.freeColumn(name))
      .filter((c): c is ColumnMeta => c !== undefined)
      .slice(0, 8);
    let options: { readonly row: Map<string, unknown>; readonly changed: number }[] = [
      { row: new Map(row), changed: 0 },
    ];
    for (const column of columns) {
      const current = row.get(column.name) ?? null;
      const values: unknown[] = knownValues(column).filter((v) => v !== current);
      if (current === null) values.push(this.ctx.fresh(column, 1));
      else if (column.nullable) values.push(null);
      options = options.flatMap((option) => [
        option,
        ...values.map((value) => ({
          row: new Map(option.row).set(column.name, value),
          changed: option.changed + 1,
        })),
      ]);
      if (options.length > 1000) break;
    }
    options.sort((a, b) => a.changed - b.changed);
    for (const option of options) if (option.changed > 0) yield option.row;
  }
}

function knownValues(column: ColumnMeta): readonly unknown[] {
  if (column.dataType.kind === 'enum') return column.dataType.variants;
  return column.dataType.kind === 'boolean' ? [true, false] : [];
}

/** The column in `col`, `col::text`, `lower(col)`, `coalesce(col, …)` or `length(btrim(col))`. */
function innerColumn(expr: CheckExpr): string | undefined {
  if (expr.kind === 'column') return expr.name;
  if (expr.kind === 'cast') return innerColumn(expr.expr);
  if (expr.kind === 'call' && expr.args[0]) return innerColumn(expr.args[0]);
  return undefined;
}

/** Converts a value to what the column stores, or returns undefined when it cannot hold it. */
function fitToColumn(column: ColumnMeta, value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null) return column.nullable ? null : undefined;
  const type = column.dataType;
  switch (type.kind) {
    case 'string':
      if (typeof value !== 'string') return undefined;
      return type.maxLength !== undefined && value.length > type.maxLength ? undefined : value;
    case 'enum':
      return typeof value === 'string' && type.variants.includes(value) ? value : undefined;
    case 'integer':
      if (typeof value === 'boolean') return Number(value);
      return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
    case 'decimal': {
      const n = Number(value);
      if (Number.isNaN(n)) return undefined;
      const rounded = Number(n.toFixed(type.scale ?? 2));
      return type.asString ? rounded.toFixed(type.scale ?? 2) : rounded;
    }
    case 'boolean':
      if (typeof value === 'number') return value !== 0;
      return typeof value === 'boolean' ? value : undefined;
    case 'datetime':
      return value instanceof Date ? value : undefined;
    case 'uuid':
      return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
    case 'array':
      return Array.isArray(value) ? value : undefined;
    default:
      return value;
  }
}
