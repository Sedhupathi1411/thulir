import { describe, expect, it } from 'vitest';
import type { ColumnDataType, ColumnMeta } from '../schema/types.ts';
import { createPrng } from '../seed/prng.ts';
import { parseCheck } from './parse.ts';
import { checkPasses, solveChecks } from './solve.ts';

const column = (name: string, dataType: ColumnDataType, nullable = true): ColumnMeta => ({
  name,
  propertyName: name,
  dataType,
  nullable,
  primaryKey: false,
  unique: false,
  autoIncrement: false,
  hasDefault: false,
});
const text: ColumnDataType = { kind: 'string' };
const int: ColumnDataType = { kind: 'integer' };

function solve(
  sql: string,
  row: Record<string, unknown>,
  types: Record<string, ColumnDataType> = {},
): Record<string, unknown> | undefined {
  const check = parseCheck(sql);
  if (!check) throw new Error(`Did not parse: ${sql}`);
  const columns = new Map(Object.entries(types).map(([n, t]) => [n, column(n, t)]));
  const solution = solveChecks([check], new Map(Object.entries(row)), {
    freeColumn: (name) => columns.get(name),
    fresh: (c) =>
      ({ integer: 7, datetime: new Date('2025-01-05'), array: ['en'], json: { a: 1 } })[
        c.dataType.kind as string
      ] ?? 'Summer Sale',
    prng: createPrng(1),
  }).next().value;
  if (solution) expect(checkPasses(check, solution)).toBe(true);
  return solution && Object.fromEntries(solution);
}

describe('CHECK constraints from real schemas', () => {
  it('leaves a row alone when it passes, also when the result is unknown', () => {
    expect(solve("status IN ('a', 'b')", { status: 'b' }, { status: text })).toEqual({
      status: 'b',
    });
    expect(solve('price > 0', { price: null }, { price: int })).toEqual({ price: null });
  });

  it.each([
    // rybbit, skateshop, sim, lobe-chat, openstatus, morphic
    [`"type" IS NULL OR "type" IN ('web', 'mobile')`, { type: 'x' }, { type: text }],
    [`"color" ~ '^#[0-9a-f]{6}$'`, { color: 'blue' }, { color: text }],
    [
      `"slug" ~ '^[^/?#%[:space:]]+$' and "slug" not in ('.', '..')`,
      { slug: 'a b' },
      { slug: text },
    ],
    [`"email" = lower("email")`, { email: 'A@B.co' }, { email: text }],
    [`length(btrim("name")) > 0`, { name: '  ' }, { name: text }],
    [`length("hash") = 64`, { hash: 'abc' }, { hash: text }],
    [`"end_ms" > "start_ms"`, { start_ms: 9, end_ms: 3 }, { end_ms: int }],
    [
      `NOT ("deleted" AND "active")`,
      { deleted: true, active: true },
      { active: { kind: 'boolean' } },
    ],
    [`cardinality("scopes") > 0`, { scopes: [] }, { scopes: { kind: 'array', element: text } }],
    [`"locale" = any("locales")`, { locale: 'x', locales: ['en'] }, { locale: text }],
    [`jsonb_typeof("config") = 'object'`, { config: [] }, { config: { kind: 'json' } }],
    [`num_nonnulls("a", "b") = 1`, { a: 'x', b: 'y' }, { a: text, b: text }],
    [
      `("status" = 'done') = ("done_at" IS NOT NULL)`,
      { status: 'done', done_at: null },
      { done_at: { kind: 'datetime' } },
    ],
    [
      `CASE WHEN "kind" = 'team' THEN "team" IS NOT NULL ELSE "team" IS NULL END`,
      { kind: 'team', team: null },
      { team: text },
    ],
    [
      `("kind" = 'percent' and "percent" between 1 and 100 and "amount" is null) or ("kind" = 'amount' and "amount" > 0 and "percent" is null)`,
      { kind: 'percent', percent: 400, amount: 4 },
      { kind: text, percent: int, amount: int },
    ],
    [`"state" = ANY(ARRAY['on', 'off']::text[])`, { state: 'x' }, { state: text }],
    [
      `"meta" IS NULL OR "meta" ->> 'source' = 'owner'`,
      { meta: { a: 1 } },
      { meta: { kind: 'json' } },
    ],
  ] as [string, Record<string, unknown>, Record<string, ColumnDataType>][])(
    'repairs %s',
    (sql, row, types) => {
      expect(solve(sql, row, types)).toBeDefined();
    },
  );

  it('prefers a realistic value in another spelling', () => {
    expect(solve(`code ~ '^[A-Z0-9-]{3,32}$'`, { code: 'Summer Sale' }, { code: text })).toEqual({
      code: 'SUMMER-SALE',
    });
  });

  it('gives up without changing columns it may not touch', () => {
    expect(solve('a = b', { a: 1, b: 2 })).toBeUndefined();
  });

  it('does not read SQL it does not know', () => {
    expect(parseCheck('ST_IsValid(geom) AND x @> y')).toBeUndefined();
    expect(parseCheck("a = 'unterminated")).toBeUndefined();
  });
});
