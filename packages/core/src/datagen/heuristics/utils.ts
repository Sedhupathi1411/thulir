import type { Faker } from '@faker-js/faker';
import type { ColumnDataType, ColumnMeta, TableMeta } from '../../schema/types.ts';
import type { HeuristicInput } from './types.ts';

export function normalizeIdentifierTokens(raw: string): readonly string[] {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

  if (!spaced) return [];
  return spaced.split('_').filter((part) => part.length > 0);
}

export function normalizedColumnKey(column: ColumnMeta): string {
  const propTokens = normalizeIdentifierTokens(column.propertyName);
  if (propTokens.length > 0) return propTokens.join('_');
  return normalizeIdentifierTokens(column.name).join('_');
}

export function normalizedTableInfo(table: TableMeta): {
  readonly tokens: readonly string[];
  readonly joined: string;
  readonly last: string;
} {
  const tokens = normalizeIdentifierTokens(table.baseName ?? table.name);
  return {
    tokens,
    joined: tokens.join('_'),
    last: tokens[tokens.length - 1] ?? '',
  };
}

/**
 * Matches either an exact normalized key (e.g. `phone`) or a `_`-delimited suffix
 * (e.g. `leader_phone`, `billing_email`, `access_token_expires_at`).
 */
export function matchesExactOrSuffix(key: string, candidates: readonly string[]): boolean {
  for (const candidate of candidates) {
    if (key === candidate || key.endsWith(`_${candidate}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Matches a `_`-delimited prefix (e.g. `is_active`, `has_access`).
 */
export function matchesPrefix(key: string, prefixes: readonly string[]): boolean {
  for (const prefix of prefixes) {
    if (key.startsWith(`${prefix}_`)) {
      return true;
    }
  }
  return false;
}

const HIGHER_EDUCATION = ['college', 'university', 'institute', 'institution'] as const;

/**
 * Whether the row describes a student: `leader_year` counts when the table also has `leader_college`,
 * and for `also: 'department'` a `leader_department` too.
 */
export function isBesideCollege(
  { table, column, key }: HeuristicInput,
  also?: 'department',
): boolean {
  const prefix = key.slice(0, key.lastIndexOf('_') + 1);
  const has = (...names: readonly string[]): boolean =>
    findSiblingColumn(
      table,
      column,
      names.flatMap((name) => [`${prefix}${name}`, `${prefix}${name}_name`]),
    ) !== undefined;
  return has(...HIGHER_EDUCATION) && (!also || has('department', 'dept', 'branch'));
}

export function findSiblingColumn(
  table: TableMeta,
  currentColumn: ColumnMeta,
  candidateKeys: readonly string[],
): ColumnMeta | undefined {
  const keySet = new Set(candidateKeys);
  for (const col of table.columns) {
    if (col.propertyName === currentColumn.propertyName && col.name === currentColumn.name) {
      continue;
    }
    if (keySet.has(normalizedColumnKey(col))) {
      return col;
    }
  }
  return undefined;
}

/**
 * Finds a sibling status/state column, preferring exact `status`/`state` first
 * and falling back to prefixed status columns like `payment_status` or `order_state`.
 */
export function findSiblingStatusColumn(
  table: TableMeta,
  currentColumn: ColumnMeta,
): ColumnMeta | undefined {
  const exact = findSiblingColumn(table, currentColumn, ['status', 'state']);
  if (exact) return exact;

  let fallbackStringCol: ColumnMeta | undefined;
  for (const col of table.columns) {
    if (col.propertyName === currentColumn.propertyName && col.name === currentColumn.name) {
      continue;
    }
    const key = normalizedColumnKey(col);
    if (!key.endsWith('_status') && !key.endsWith('_state')) {
      continue;
    }
    if (col.dataType.kind === 'enum') {
      return col;
    }
    if (!fallbackStringCol && col.dataType.kind === 'string') {
      fallbackStringCol = col;
    }
  }
  return fallbackStringCol;
}

export function clampString(value: string, maxLength?: number): string {
  if (maxLength !== undefined && maxLength > 0 && value.length > maxLength) {
    return value.slice(0, maxLength);
  }
  return value;
}

export function applyUniqueSalt(
  base: string,
  attempt: number,
  separator: string,
  maxLength?: number,
): string {
  if (attempt <= 0) {
    return clampString(base, maxLength);
  }
  const suffix = `${separator}${attempt}`;
  if (maxLength !== undefined && maxLength > 0) {
    if (suffix.length >= maxLength) {
      return suffix.slice(suffix.length - maxLength);
    }
    const maxBaseLen = maxLength - suffix.length;
    return `${base.slice(0, maxBaseLen)}${suffix}`;
  }
  return `${base}${suffix}`;
}

export function slugify(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : 'item';
}

export function formatEmailWithSalt(
  localPart: string,
  domain: string,
  attempt: number,
  maxLength?: number,
): string {
  const cleanLocal = localPart.length > 0 ? localPart : 'user';
  const suffix = attempt > 0 ? `.${attempt}` : '';
  const atDomain = `@${domain}`;

  if (maxLength !== undefined && maxLength > 0) {
    const budget = maxLength - atDomain.length - suffix.length;
    if (budget > 0) {
      return `${cleanLocal.slice(0, budget)}${suffix}${atDomain}`;
    }
    return clampString(`${cleanLocal}${suffix}${atDomain}`, maxLength);
  }
  return `${cleanLocal}${suffix}${atDomain}`;
}

export function coerceToDate(value: unknown, fallback: Date): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return fallback;
}

export type TemporalFormatKind = 'datetime' | 'date' | 'iso_datetime' | 'iso_date' | 'iso_time';

export function formatTemporal(
  date: Date,
  kind: TemporalFormatKind,
  maxLength?: number,
): Date | string {
  switch (kind) {
    case 'datetime':
      return date;
    case 'date':
    case 'iso_date':
      return clampString(date.toISOString().slice(0, 10), maxLength);
    case 'iso_datetime':
      return clampString(date.toISOString(), maxLength);
    case 'iso_time':
      return clampString(date.toISOString().slice(11, 19), maxLength);
  }
}

export function dateOnOrAfter(base: Date, now: Date, faker: Faker, strictlyAfter: boolean): Date {
  const baseMs = base.getTime();
  const nowMs = now.getTime();
  const minDeltaMs = strictlyAfter ? 3_600_000 : 0;

  if (nowMs > baseMs + minDeltaMs) {
    const maxSpan = Math.min(nowMs - baseMs, 365 * 86_400_000);
    const delta = faker.number.int({ min: Math.min(minDeltaMs, maxSpan), max: maxSpan });
    return new Date(baseMs + delta);
  }

  const delta = faker.number.int({
    min: strictlyAfter ? 3_600_000 : 0,
    max: 30 * 86_400_000,
  });
  return new Date(baseMs + delta);
}

/** Bounds of a decimal column: its CHECK constraints and the largest value `numeric(p, s)` holds. */
export function decimalBounds(dataType: Extract<ColumnDataType, { kind: 'decimal' }>): {
  readonly min: number;
  readonly max: number;
} {
  const { precision, scale = 0, min, max } = dataType;
  const limit =
    precision === undefined
      ? Number.POSITIVE_INFINITY
      : Number((10 ** (precision - scale) - 10 ** -scale).toFixed(Math.max(0, scale)));
  return { min: Math.max(min ?? -limit, -limit), max: Math.min(max ?? limit, limit) };
}

/**
 * Fits a preferred numeric range inside hard bounds (SQL CHECK constraints, integer width).
 * When the two do not overlap, returns a same-sized window at the nearest bound so generated
 * values always satisfy the constraint and still vary.
 */
export function fitNumericRange(
  preferred: { readonly min: number; readonly max: number },
  lower = Number.NEGATIVE_INFINITY,
  upper = Number.POSITIVE_INFINITY,
): { readonly min: number; readonly max: number } {
  const min = Math.max(preferred.min, lower);
  const max = Math.min(preferred.max, upper);
  if (min <= max) return { min, max };

  const span = preferred.max - preferred.min;
  if (lower > preferred.max) {
    return { min: lower, max: Math.max(lower, Math.min(upper, lower + span)) };
  }
  // Stay non-negative unless the constraint itself forces negative values
  const floor = upper >= 0 ? 0 : Number.NEGATIVE_INFINITY;
  return { min: Math.min(upper, Math.max(lower, floor, upper - span)), max: upper };
}
