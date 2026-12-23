import type { ColumnDataType } from '../../schema/types.ts';
import type { HeuristicInput, InferredColumnRule } from './types.ts';
import {
  decimalBounds,
  fitNumericRange,
  isBesideCollege,
  matchesExactOrSuffix,
  matchesPrefix,
} from './utils.ts';

type NumericDataType = Extract<ColumnDataType, { kind: 'integer' | 'decimal' }>;

const MINOR_CURRENCY_SUFFIXES = ['cents', 'paise', 'minor_units'] as const;

const MONETARY_SUFFIXES = [
  'price',
  'mrp',
  'amount',
  'total',
  'subtotal',
  'gross',
  'net',
  'taxable',
  'cost',
  'fee',
  'charges',
  'surcharge',
  'balance',
  'tax',
  'discount',
  'salary',
  'budget',
  'revenue',
] as const;

const COUNT_SUFFIXES = [
  'quantity',
  'qty',
  'count',
  'copies',
  'seats',
  'stock',
  'inventory',
  'capacity',
  'limit',
  'cap',
  'quota',
  'attempts',
  'retries',
  'pages',
] as const;

const STOCK_WORDS = /stock|inventor|warehouse|available|reserved|on_?hand|(^|_)(min|max)(_|$)/i;

const ORDERING_SUFFIXES = [
  'sort_order',
  'sort_index',
  'chunk_index',
  'display_order',
  'order_index',
  'position',
  'pos',
  'seq',
  'sequence',
  'page',
  'rank',
  'priority',
  'weight',
] as const;

const HTTP_STATUS_CODES = [200, 200, 200, 201, 204, 400, 401, 404, 500] as const;

function maxForInteger(dataType: Extract<ColumnDataType, { kind: 'integer' }>): number {
  if (dataType.bytes === 1) return dataType.unsigned ? 255 : 127;
  if (dataType.bytes === 2) return dataType.unsigned ? 65_535 : 32_767;
  if (dataType.bytes === 8) return Number.MAX_SAFE_INTEGER;
  return 2_147_483_647;
}

function clampIntRange(
  dataType: Extract<ColumnDataType, { kind: 'integer' }>,
  min: number,
  max: number,
): { readonly min: number; readonly max: number } {
  const typeMax = Math.min(maxForInteger(dataType), dataType.max ?? Number.POSITIVE_INFINITY);
  return fitNumericRange({ min, max }, dataType.min, typeMax);
}

function decimalRange(
  dataType: Extract<ColumnDataType, { kind: 'decimal' }>,
  min: number,
  max: number,
): { readonly min: number; readonly max: number } {
  const bounds = decimalBounds(dataType);
  return fitNumericRange({ min, max }, bounds.min, bounds.max);
}

function formatDecimalValue(
  dataType: Extract<ColumnDataType, { kind: 'decimal' }>,
  val: number,
  defaultScale = 2,
): number | string {
  const scale = dataType.scale ?? defaultScale;
  return dataType.asString ? val.toFixed(scale) : val;
}

export function resolveNumericHeuristic(
  input: HeuristicInput,
  dataType: NumericDataType,
): InferredColumnRule | undefined {
  const { key, table } = input;
  if (dataType.kind === 'decimal') {
    if (matchesExactOrSuffix(key, ['latitude', 'lat'])) {
      const scale = dataType.scale ?? 6;
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'geographic latitude',
        generate: ({ faker }) =>
          formatDecimalValue(dataType, faker.location.latitude({ precision: scale }), scale),
      };
    }

    if (matchesExactOrSuffix(key, ['longitude', 'lng', 'lon'])) {
      const scale = dataType.scale ?? 6;
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'geographic longitude',
        generate: ({ faker }) =>
          formatDecimalValue(dataType, faker.location.longitude({ precision: scale }), scale),
      };
    }
  }

  if (dataType.kind === 'integer') {
    if (matchesExactOrSuffix(key, ['birth_year'])) {
      const range = clampIntRange(dataType, 1960, 2005);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'birth year',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (
      matchesExactOrSuffix(key, ['year_of_study', 'study_year']) ||
      (matchesExactOrSuffix(key, ['year']) && isBesideCollege(input, 'department'))
    ) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'year of study (1-4)',
        generate: ({ faker }) => faker.number.int({ min: 1, max: 4 }),
      };
    }

    if (matchesExactOrSuffix(key, ['year'])) {
      const range =
        dataType.bytes === 1 ? clampIntRange(dataType, 1, 4) : clampIntRange(dataType, 2020, 2026);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'calendar / cohort year',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (matchesExactOrSuffix(key, ['month'])) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'calendar month (1-12)',
        generate: ({ faker }) => faker.number.int({ min: 1, max: 12 }),
      };
    }

    if (key === 'day' || key === 'day_of_month') {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'day of month (1-28)',
        generate: ({ faker }) => faker.number.int({ min: 1, max: 28 }),
      };
    }

    if (matchesExactOrSuffix(key, ['age'])) {
      const range = clampIntRange(dataType, 18, 80);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'person age',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (matchesExactOrSuffix(key, ['port'])) {
      const range = clampIntRange(dataType, 1024, 65_535);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'network port number',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (matchesExactOrSuffix(key, MINOR_CURRENCY_SUFFIXES)) {
      const range = clampIntRange(dataType, 100, 50_000);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'monetary minor units',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (matchesExactOrSuffix(key, ['duration_ms', 'timeout_ms', 'latency_ms', 'ms'])) {
      const range = clampIntRange(dataType, 50, 5_000);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'duration in milliseconds',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (
      matchesExactOrSuffix(key, [
        'duration_sec',
        'duration_seconds',
        'timeout_seconds',
        'ttl',
        'ttl_seconds',
        'seconds',
      ])
    ) {
      const range = clampIntRange(dataType, 30, 3_600);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'duration in seconds',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (matchesExactOrSuffix(key, ['size_bytes', 'file_size', 'byte_size', 'bytes'])) {
      const range = clampIntRange(dataType, 1_024, 10_485_760);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'size in bytes',
        generate: ({ faker }) => faker.number.int(range),
      };
    }

    if (matchesExactOrSuffix(key, ['width', 'height'])) {
      const range = clampIntRange(dataType, 100, 1_920);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'pixel dimension',
        generate: ({ faker }) => faker.number.int(range),
      };
    }
  }

  if (matchesExactOrSuffix(key, ['rating', 'stars'])) {
    if (dataType.kind === 'decimal') {
      const scale = Math.min(dataType.scale ?? 1, 2);
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'rating (1.0-5.0)',
        generate: ({ faker }) =>
          formatDecimalValue(
            dataType,
            faker.number.float({ ...decimalRange(dataType, 1, 5), fractionDigits: scale }),
            scale,
          ),
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'rating (1-5)',
      generate: ({ faker }) => faker.number.int(clampIntRange(dataType, 1, 5)),
    };
  }

  if (matchesExactOrSuffix(key, ['percent', 'percentage', 'pct', 'tax_rate', 'discount_rate'])) {
    if (dataType.kind === 'decimal') {
      const scale = dataType.scale ?? 2;
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'percentage (0-100)',
        generate: ({ faker }) =>
          formatDecimalValue(
            dataType,
            faker.number.float({ ...decimalRange(dataType, 0, 100), fractionDigits: scale }),
            scale,
          ),
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'percentage (0-100)',
      generate: ({ faker }) => faker.number.int(clampIntRange(dataType, 0, 100)),
    };
  }

  if (matchesExactOrSuffix(key, MONETARY_SUFFIXES)) {
    if (dataType.kind === 'decimal') {
      const scale = dataType.scale ?? 2;
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: 'monetary amount',
        generate: ({ faker }) =>
          formatDecimalValue(
            dataType,
            faker.number.float({ ...decimalRange(dataType, 10, 10_000), fractionDigits: scale }),
            scale,
          ),
      };
    }
    const range = clampIntRange(dataType, 10, 10_000);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'monetary amount',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (dataType.kind === 'integer' && matchesExactOrSuffix(key, COUNT_SUFFIXES)) {
    // People order a few of something, while a warehouse stocks many
    const isOrdered =
      matchesExactOrSuffix(key, ['quantity', 'qty']) &&
      !STOCK_WORDS.test(`${table.baseName ?? table.name}_${key}`);
    const range = clampIntRange(dataType, 1, isOrdered ? 5 : 50);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'item quantity / count',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (dataType.kind === 'integer' && matchesPrefix(key, ['max', 'min'])) {
    const range = clampIntRange(dataType, 1, 100);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'configured numeric bound',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (
    dataType.kind === 'integer' &&
    matchesExactOrSuffix(key, ['status_code', 'response_status', 'http_status'])
  ) {
    const allowed = HTTP_STATUS_CODES.filter(
      (code) =>
        code >= (dataType.min ?? Number.NEGATIVE_INFINITY) &&
        code <= (dataType.max ?? Number.POSITIVE_INFINITY),
    );
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'HTTP status code',
      generate: ({ faker }) =>
        allowed.length > 0
          ? faker.helpers.arrayElement(allowed)
          : faker.number.int(clampIntRange(dataType, 200, 599)),
    };
  }

  if (
    dataType.kind === 'integer' &&
    matchesExactOrSuffix(key, ['response_time', 'latency_ms', 'duration_ms'])
  ) {
    const range = clampIntRange(dataType, 10, 1500);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'response time / duration (ms)',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (dataType.kind === 'integer' && matchesExactOrSuffix(key, ['tokens'])) {
    const range = clampIntRange(dataType, 10, 4000);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'AI token count',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (dataType.kind === 'integer' && matchesExactOrSuffix(key, ['dimensions'])) {
    const range = clampIntRange(dataType, 64, 1536);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'vector dimensions',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (dataType.kind === 'integer' && matchesExactOrSuffix(key, ['score'])) {
    const range = clampIntRange(dataType, 0, 100);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'numeric score (0-100)',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (
    dataType.kind === 'integer' &&
    matchesExactOrSuffix(key, ['version', 'revision', 'counter'])
  ) {
    const range = clampIntRange(dataType, 1, 10);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'integer version / revision number',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  if (dataType.kind === 'integer' && matchesExactOrSuffix(key, ORDERING_SUFFIXES)) {
    const range = clampIntRange(dataType, 1, 100);
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'ordering / priority value',
      generate: ({ faker }) => faker.number.int(range),
    };
  }

  return undefined;
}
