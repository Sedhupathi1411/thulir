import type { HeuristicInput, InferredColumnRule } from './types.ts';
import {
  coerceToDate,
  dateOnOrAfter,
  findSiblingColumn,
  findSiblingStatusColumn,
  formatTemporal,
  matchesExactOrSuffix,
  type TemporalFormatKind,
} from './utils.ts';

const LIFECYCLE_STATUS_MAP: Readonly<Record<string, readonly string[]>> = {
  completed_at: ['completed', 'complete', 'done', 'finished', 'closed'],
  finished_at: ['finished', 'done', 'completed', 'complete', 'closed'],
  shipped_at: ['shipped', 'delivered', 'completed', 'complete'],
  packed_at: ['packed', 'shipped', 'delivered', 'completed', 'complete'],
  delivered_at: ['delivered', 'completed', 'complete'],
  published_at: ['published', 'live', 'active'],
  canceled_at: ['canceled', 'cancelled'],
  cancelled_at: ['canceled', 'cancelled'],
  paid_at: ['paid', 'settled', 'completed', 'complete'],
  verified_at: ['verified', 'active', 'confirmed'],
  checked_at: ['checked', 'verified', 'completed', 'done'],
  approved_at: ['approved', 'accepted', 'active', 'completed'],
  rejected_at: ['rejected', 'declined', 'denied'],
  accepted_at: ['accepted', 'approved', 'active'],
  revoked_at: ['revoked', 'inactive', 'disabled'],
  resolved_at: ['resolved', 'closed', 'done', 'completed'],
  closed_at: ['closed', 'resolved', 'done', 'completed'],
  sent_at: ['sent', 'delivered', 'opened', 'clicked'],
  suspended_at: ['suspended', 'banned', 'disabled'],
};

const SOFT_DELETE_KEYS = ['deleted_at', 'archived_at', 'removed_at'] as const;

export const CREATION_DATE_KEYS = [
  'created_at',
  'inserted_at',
  'registered_at',
  'joined_at',
  'signed_up_at',
  'enrolled_at',
  'submitted_at',
] as const;

const UPDATE_DATE_KEYS = ['updated_at', 'modified_at', 'last_modified_at'] as const;

const ACTIVITY_DATE_KEYS = [
  'last_login_at',
  'last_seen_at',
  'last_active_at',
  'last_signed_in_at',
  'logged_in_at',
  'accessed_at',
] as const;

const START_DATE_CANDIDATES = [
  'starts_at',
  'start_date',
  'started_at',
  'begins_at',
  'valid_from',
  'effective_from',
  'from_date',
  'opens_at',
] as const;

const END_DATE_SUFFIXES = [
  'expires',
  'ends_at',
  'end_date',
  'ended_at',
  'expires_at',
  'expiry_date',
  'expiration_date',
  'valid_until',
  'valid_to',
  'due_at',
  'due_date',
  'closes_at',
  'until',
] as const;

const EXPIRY_OR_DUE_SUFFIXES = [
  'expires',
  'expires_at',
  'expiry_date',
  'expiration_date',
  'due_at',
  'due_date',
  'until',
] as const;

const BIRTH_DATE_KEYS = ['birth_date', 'date_of_birth', 'dob', 'birthday'] as const;

function resolveLifecycleStates(key: string): readonly string[] | undefined {
  const exact = LIFECYCLE_STATUS_MAP[key];
  if (exact) return exact;

  for (const [suffix, states] of Object.entries(LIFECYCLE_STATUS_MAP)) {
    if (key.endsWith(`_${suffix}`)) {
      return states;
    }
  }
  return undefined;
}

const YEAR_MS = 365 * 86_400_000;

/** Keeps the value when it is late enough, and otherwise its relative place in the time that is left. */
function moveAfter(kind: TemporalFormatKind, maxLength?: number) {
  return (value: unknown, date: Date, now: Date): unknown => {
    const ms = coerceToDate(value, now).getTime();
    const floor = date.getTime();
    if (isDateOnlyKind(kind) ? ms >= floor - (floor % 86_400_000) : ms >= floor) return value;
    const place = Math.min(1, Math.max(0, 1 - (now.getTime() - ms) / YEAR_MS));
    const left = Math.max(0, now.getTime() - floor);
    return formatTemporal(new Date(floor + Math.floor(place * left)), kind, maxLength);
  };
}

function isDateOnlyKind(kind: TemporalFormatKind): boolean {
  return kind === 'date' || kind === 'iso_date';
}

export function resolveTemporalHeuristic(
  { table, column, key }: HeuristicInput,
  kind: TemporalFormatKind,
  maxLength?: number,
): InferredColumnRule | undefined {
  if (kind === 'iso_time') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'time of day (HH:MM:SS)',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.recent({ days: 7, refDate: now }), 'iso_time', maxLength),
    };
  }

  if (column.nullable && matchesExactOrSuffix(key, SOFT_DELETE_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'nullable soft-delete timestamp defaults to null',
      generate: () => null,
    };
  }

  const lifecycleStates = resolveLifecycleStates(key);
  if (column.nullable && lifecycleStates) {
    const statusCol = findSiblingStatusColumn(table, column);
    const createdCol =
      (/(completed|finished|closed|resolved)_at$/.test(key)
        ? findSiblingColumn(table, column, ['started_at'])
        : undefined) ?? findSiblingColumn(table, column, ['created_at', 'inserted_at']);
    if (statusCol) {
      const activeSet = new Set(lifecycleStates);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `lifecycle timestamp coherent with row.${statusCol.propertyName}`,
        generate: (ctx) => {
          const statusVal = String(ctx.row[statusCol.propertyName] ?? '').toLowerCase();
          if (!activeSet.has(statusVal)) {
            return null;
          }
          if (createdCol) {
            const base = coerceToDate(ctx.row[createdCol.propertyName], ctx.now);
            return formatTemporal(dateOnOrAfter(base, ctx.now, ctx.faker, false), kind, maxLength);
          }
          return formatTemporal(
            ctx.faker.date.recent({ days: 14, refDate: ctx.now }),
            kind,
            maxLength,
          );
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'nullable lifecycle timestamp defaults to null',
      generate: () => null,
    };
  }

  if (matchesExactOrSuffix(key, CREATION_DATE_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'creation timestamp',
      moveAfter: moveAfter(kind, maxLength),
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.past({ years: 1, refDate: now }), kind, maxLength),
    };
  }

  if (matchesExactOrSuffix(key, UPDATE_DATE_KEYS)) {
    const createdCol = findSiblingColumn(table, column, ['created_at', 'inserted_at']);
    if (createdCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived >= row.${createdCol.propertyName}`,
        generate: (ctx) => {
          const created = coerceToDate(ctx.row[createdCol.propertyName], ctx.now);
          return formatTemporal(dateOnOrAfter(created, ctx.now, ctx.faker, false), kind, maxLength);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'update timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.recent({ days: 30, refDate: now }), kind, maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ACTIVITY_DATE_KEYS)) {
    const createdCol = findSiblingColumn(table, column, ['created_at', 'inserted_at']);
    if (createdCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `activity timestamp >= row.${createdCol.propertyName}`,
        generate: (ctx) => {
          const created = coerceToDate(ctx.row[createdCol.propertyName], ctx.now);
          return formatTemporal(dateOnOrAfter(created, ctx.now, ctx.faker, false), kind, maxLength);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'recent activity timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.recent({ days: 30, refDate: now }), kind, maxLength),
    };
  }

  // `period_end` and `trial_end` follow `period_start` and `trial_start`
  if (key.endsWith('_end')) {
    const startCol = findSiblingColumn(table, column, [key.replace(/end$/, 'start')]);
    if (startCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `30 days after row.${startCol.propertyName}`,
        generate: (ctx) => {
          const start = coerceToDate(ctx.row[startCol.propertyName], ctx.now);
          return formatTemporal(new Date(start.getTime() + 30 * 86_400_000), kind, maxLength);
        },
      };
    }
  }

  const startsAfterCreation =
    key === 'started_at' && findSiblingColumn(table, column, ['created_at', 'inserted_at']);
  if ((START_DATE_CANDIDATES as readonly string[]).includes(key) && !startsAfterCreation) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'range start timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.past({ years: 1, refDate: now }), kind, maxLength),
    };
  }

  if (matchesExactOrSuffix(key, END_DATE_SUFFIXES) || key === 'not_before') {
    const startCol =
      findSiblingColumn(table, column, START_DATE_CANDIDATES) ??
      (matchesExactOrSuffix(key, EXPIRY_OR_DUE_SUFFIXES) || key === 'not_before'
        ? findSiblingColumn(table, column, ['created_at'])
        : undefined);
    if (startCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived > row.${startCol.propertyName}`,
        generate: (ctx) => {
          const start = coerceToDate(ctx.row[startCol.propertyName], ctx.now);
          if (isDateOnlyKind(kind)) {
            const days = ctx.faker.number.int({ min: 1, max: 30 });
            return formatTemporal(new Date(start.getTime() + days * 86_400_000), kind, maxLength);
          }
          const deltaMs = ctx.faker.number.int({ min: 3_600_000, max: 30 * 86_400_000 });
          return formatTemporal(new Date(start.getTime() + deltaMs), kind, maxLength);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'range end timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.soon({ days: 30, refDate: now }), kind, maxLength),
    };
  }

  if (matchesExactOrSuffix(key, BIRTH_DATE_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'birth date',
      generate: ({ faker, now }) =>
        formatTemporal(
          faker.date.birthdate({ min: 18, max: 65, mode: 'age', refDate: now }),
          kind,
          maxLength,
        ),
    };
  }

  // Generic domain event timestamps (`*_at`, `at`, `timestamp`, `*_timestamp`)
  if (
    key.endsWith('_start') ||
    key === 'at' ||
    key.endsWith('_at') ||
    key === 'timestamp' ||
    key.endsWith('_timestamp')
  ) {
    const createdCol =
      (/(completed|finished|closed|resolved)_at$/.test(key)
        ? findSiblingColumn(table, column, ['started_at'])
        : undefined) ?? findSiblingColumn(table, column, ['created_at', 'inserted_at']);
    if (createdCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `event timestamp >= row.${createdCol.propertyName}`,
        generate: (ctx) => {
          const created = coerceToDate(ctx.row[createdCol.propertyName], ctx.now);
          return formatTemporal(dateOnOrAfter(created, ctx.now, ctx.faker, false), kind, maxLength);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'event timestamp',
      moveAfter: moveAfter(kind, maxLength),
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.past({ years: 1, refDate: now }), kind, maxLength),
    };
  }

  // Generic calendar date columns (`date` or `*_date`)
  if (key === 'date' || key.endsWith('_date')) {
    const dateKind: TemporalFormatKind = kind === 'datetime' ? 'datetime' : 'iso_date';
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'calendar date',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.past({ years: 1, refDate: now }), dateKind, maxLength),
    };
  }

  return undefined;
}

/**
 * Detects ISO-8601 timestamps, dates, and times stored in `text()` / `varchar()` columns
 * (common in SQLite and cross-dialect Drizzle schemas).
 */
export function resolveStringTemporalHeuristic(
  input: HeuristicInput,
  maxLength?: number,
): InferredColumnRule | undefined {
  const { key } = input;

  if (key === 'time' || (key.endsWith('_time') && key !== 'time_zone')) {
    return resolveTemporalHeuristic(input, 'iso_time', maxLength);
  }

  if (
    key === 'date' ||
    key.endsWith('_date') ||
    matchesExactOrSuffix(key, BIRTH_DATE_KEYS) ||
    key === 'valid_from' ||
    key === 'valid_to' ||
    key === 'effective_from'
  ) {
    return resolveTemporalHeuristic(input, 'iso_date', maxLength);
  }

  if (
    key === 'at' ||
    key.endsWith('_at') ||
    key === 'timestamp' ||
    key.endsWith('_timestamp') ||
    key.endsWith('_until') ||
    key === 'not_before'
  ) {
    return resolveTemporalHeuristic(input, 'iso_datetime', maxLength);
  }

  return undefined;
}
