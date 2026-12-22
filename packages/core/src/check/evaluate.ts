import type { CheckExpr, CompareOp } from './parse.ts';

/** Row values by SQL column name. */
export type CheckRow = ReadonlyMap<string, unknown>;

/** Thrown for SQL that parses but that Thulir cannot evaluate, so the check is left alone. */
export class UnsupportedCheck extends Error {}

const POSIX_CLASSES: Readonly<Record<string, string>> = {
  space: '\\s',
  digit: '0-9',
  alpha: 'A-Za-z',
  alnum: 'A-Za-z0-9',
  lower: 'a-z',
  upper: 'A-Z',
  xdigit: '0-9A-Fa-f',
};

const compiledPatterns = new Map<string, RegExp | null>();

export function toRegExp(pattern: string, ignoreCase: boolean): RegExp {
  const key = `${ignoreCase ? 'i' : ''}/${pattern}`;
  let compiled = compiledPatterns.get(key);
  if (compiled === undefined) {
    const source = pattern.replace(/\[:(\w+):\]/g, (all, name) => POSIX_CLASSES[name] ?? all);
    try {
      compiled = new RegExp(source, ignoreCase ? 'is' : 's');
    } catch {
      compiled = null;
    }
    compiledPatterns.set(key, compiled);
  }
  if (!compiled) throw new UnsupportedCheck();
  return compiled;
}

function toComparable(value: unknown, other: unknown): string | number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint' || typeof value === 'boolean') return Number(value);
  if (typeof value === 'string') {
    if (other instanceof Date) return Date.parse(value);
    if (typeof other === 'number' || typeof other === 'bigint') return Number(value);
    return value;
  }
  throw new UnsupportedCheck();
}

function compare(op: CompareOp, a: unknown, b: unknown): boolean | null {
  if (a === null || b === null) return null;
  if (typeof a === 'object' && !(a instanceof Date)) {
    if (op !== '=' && op !== '<>') throw new UnsupportedCheck();
    return (JSON.stringify(a) === JSON.stringify(b)) === (op === '=');
  }
  const left = toComparable(a, b);
  const right = toComparable(b, a);
  if (Number.isNaN(left) || Number.isNaN(right)) throw new UnsupportedCheck();
  switch (op) {
    case '=':
      return left === right;
    case '<>':
      return left !== right;
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '>':
      return left > right;
    case '>=':
      return left >= right;
  }
}

/** SQLite has no booleans, so a number is true when it is not zero. */
export function asBoolean(value: unknown): boolean | null {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  throw new UnsupportedCheck();
}

function asNumber(value: unknown): number {
  const n = typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value);
  if (value instanceof Date || typeof value === 'object' || Number.isNaN(n)) {
    throw new UnsupportedCheck();
  }
  return n;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  throw new UnsupportedCheck();
}

function jsonTypeOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function callFunction(name: string, args: readonly unknown[]): unknown {
  if (name === 'coalesce') return args.find((a) => a !== null) ?? null;
  if (name === 'num_nonnulls') return args.filter((a) => a !== null).length;
  if (name === 'num_nulls') return args.filter((a) => a === null).length;
  if (name === 'least' || name === 'greatest') {
    const present = args.filter((a) => a !== null).map(asNumber);
    if (present.length === 0) return null;
    return name === 'least' ? Math.min(...present) : Math.max(...present);
  }

  const [value] = args;
  if (value === undefined) throw new UnsupportedCheck();
  if (name === 'array_position' && Array.isArray(value)) {
    const index = value.indexOf(args[1]);
    return index < 0 ? null : index + 1;
  }
  if (args.some((a) => a === null)) return null;
  switch (name) {
    case 'lower':
      return asText(value).toLowerCase();
    case 'upper':
      return asText(value).toUpperCase();
    case 'trim':
    case 'btrim':
      if (args.length > 1) throw new UnsupportedCheck();
      return asText(value).replace(/^ +| +$/g, '');
    case 'length':
    case 'char_length':
    case 'character_length':
      if (value instanceof Uint8Array) return value.length;
      return Array.from(asText(value)).length;
    case 'octet_length':
      if (value instanceof Uint8Array) return value.length;
      return encodeURIComponent(asText(value)).replace(/%../g, '_').length;
    case 'cardinality':
      if (!Array.isArray(value)) throw new UnsupportedCheck();
      return value.length;
    case 'array_length':
      if (!Array.isArray(value)) throw new UnsupportedCheck();
      return value.length || null;
    case 'jsonb_array_length':
    case 'json_array_length':
      if (!Array.isArray(value)) throw new UnsupportedCheck();
      return value.length;
    case 'array_to_string':
      if (!Array.isArray(value)) throw new UnsupportedCheck();
      return value.filter((item) => item !== null).join(asText(args[1]));
    case 'string_to_array':
      return value === '' ? [] : asText(value).split(asText(args[1]));
    case 'jsonb_typeof':
    case 'json_typeof':
      return jsonTypeOf(value);
    case 'abs':
      return Math.abs(asNumber(value));
    default:
      throw new UnsupportedCheck();
  }
}

function cast(value: unknown, type: string): unknown {
  if (value === null) return null;
  if (/^(int|integer|int2|int4|int8|bigint|smallint)$/.test(type))
    return Math.round(asNumber(value));
  if (/^(numeric|decimal|real|float|float4|float8|double)$/.test(type)) return asNumber(value);
  if (/^(bool|boolean)$/.test(type)) return asBoolean(value);
  if (/^(text|varchar|citext)$/.test(type)) return asText(value);
  if (typeof value === 'string') return value; // 'active'::status
  throw new UnsupportedCheck();
}

/** Evaluates with SQL's three-valued logic: null means unknown. */
export function evaluateCheck(expr: CheckExpr, row: CheckRow): unknown {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'column': {
      if (!row.has(expr.name)) throw new UnsupportedCheck();
      return row.get(expr.name) ?? null;
    }
    case 'not': {
      const value = asBoolean(evaluateCheck(expr.expr, row));
      return value === null ? null : !value;
    }
    case 'and':
    case 'or': {
      const decisive = expr.kind === 'or';
      let result: boolean | null = !decisive;
      for (const item of expr.items) {
        const value = asBoolean(evaluateCheck(item, row));
        if (value === decisive) return decisive;
        if (value === null) result = null;
      }
      return result;
    }
    case 'isNull':
      return evaluateCheck(expr.expr, row) === null;
    case 'isBoolean':
      return asBoolean(evaluateCheck(expr.expr, row)) === expr.value;
    case 'compare':
      return compare(expr.op, evaluateCheck(expr.left, row), evaluateCheck(expr.right, row));
    case 'same': {
      const left = evaluateCheck(expr.left, row);
      const right = evaluateCheck(expr.right, row);
      if (left === null || right === null) return left === right;
      return compare('=', left, right);
    }
    case 'in': {
      const value = evaluateCheck(expr.expr, row);
      const results = expr.items.map((item) => compare('=', value, evaluateCheck(item, row)));
      if (results.includes(true)) return true;
      return results.includes(null) ? null : false;
    }
    case 'contains': {
      const value = evaluateCheck(expr.expr, row);
      const array = evaluateCheck(expr.array, row);
      if (value === null || array === null) return null;
      if (!Array.isArray(array)) throw new UnsupportedCheck();
      return array.some((item) => compare('=', value, item) === true);
    }
    case 'match': {
      const value = evaluateCheck(expr.expr, row);
      if (value === null) return null;
      return toRegExp(expr.pattern, expr.ignoreCase).test(asText(value));
    }
    case 'call':
      return callFunction(
        expr.name,
        expr.args.map((arg) => evaluateCheck(arg, row)),
      );
    case 'case': {
      const hit = expr.whens.find((w) => asBoolean(evaluateCheck(w.when, row)) === true);
      return evaluateCheck(hit ? hit.result : expr.otherwise, row);
    }
    case 'arithmetic': {
      const left = evaluateCheck(expr.left, row);
      const right = evaluateCheck(expr.right, row);
      if (left === null || right === null) return null;
      const [a, b] = [asNumber(left), asNumber(right)];
      if (expr.op === '+') return a + b;
      if (expr.op === '-') return a - b;
      if (expr.op === '*') return a * b;
      if (b === 0) throw new UnsupportedCheck();
      return expr.op === '/' ? a / b : a % b;
    }
    case 'cast':
      return cast(evaluateCheck(expr.expr, row), expr.type);
  }
}
