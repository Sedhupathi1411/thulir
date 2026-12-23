import type { Faker } from '@faker-js/faker';
import type { ColumnDataType } from '../../schema/types.ts';
import type { HeuristicInput, InferContext, InferredColumnRule } from './types.ts';
import {
  applyUniqueSalt,
  clampString,
  decimalBounds,
  fitNumericRange,
  matchesExactOrSuffix,
  normalizedTableInfo,
} from './utils.ts';

/**
 * Everyday values for names that no specific heuristic knows. They are good guesses, not facts about
 * the app, so the rules stay `low` confidence and `thulir inspect` still lists the columns.
 */
const WORD_LISTS: readonly (readonly [keys: readonly string[], values: readonly string[]])[] = [
  [['token_type'], ['bearer']],
  [
    ['status', 'state', 'outcome'],
    ['pending', 'active', 'completed'],
  ],
  [
    ['type', 'kind'],
    ['standard', 'custom', 'default'],
  ],
  [
    ['source', 'trigger', 'origin', 'surface'],
    ['web', 'api', 'import', 'manual'],
  ],
  [
    ['platform', 'device_type'],
    ['web', 'ios', 'android'],
  ],
  [
    ['provider', 'connector'],
    ['google', 'github', 'slack', 'stripe'],
  ],
  [
    ['action', 'event', 'operation'],
    ['created', 'updated', 'deleted', 'viewed', 'exported'],
  ],
  [
    ['permission', 'scope', 'access_level'],
    ['read', 'write', 'admin'],
  ],
  [['permissions'], ['read', 'read,write', 'read,write,admin']],
  [
    ['env', 'environment'],
    ['production', 'staging', 'development'],
  ],
  [['visibility'], ['public', 'private']],
  [
    ['severity', 'priority', 'urgency'],
    ['low', 'medium', 'high'],
  ],
  [
    ['interval', 'frequency', 'period'],
    ['day', 'week', 'month', 'year'],
  ],
  [
    ['plan', 'tier'],
    ['free', 'starter', 'pro', 'enterprise'],
  ],
  [['mode'], ['auto', 'manual']],
  [
    ['branch', 'branch_name'],
    ['main', 'develop', 'feature/search', 'fix/login'],
  ],
  [
    ['icon', 'emoji'],
    ['star', 'folder', 'bell', 'heart', 'home', 'calendar', 'tag', 'bolt'],
  ],
  [['resource_type'], ['project', 'user', 'document', 'invoice']],
  [
    ['locale', 'language', 'lang'],
    ['en', 'en-US', 'de', 'fr', 'es'],
  ],
  [['position'], ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9']],
  [['command'], ['npm run build', 'npm test', 'npm start']],
];

const QUALIFIERS = [
  'Main',
  'Weekly',
  'Monthly',
  'Internal',
  'Shared',
  'Personal',
  'Public',
  'Draft',
  'Quarterly',
  'New',
  'Default',
  'Archive',
] as const;

const TOPICS = [
  'Marketing',
  'Sales',
  'Design',
  'Finance',
  'Support',
  'Engineering',
  'Product',
  'Research',
  'Operations',
  'Launch',
  'Onboarding',
  'Travel',
] as const;

const ROLE_NAMES = ['Owner', 'Admin', 'Editor', 'Viewer', 'Billing', 'Support'] as const;

const TAG_NAMES = [
  'Urgent',
  'Bug',
  'Feature',
  'Idea',
  'Follow-up',
  'Important',
  'Personal',
  'Work',
  'Reading',
  'Inspiration',
] as const;

export function singularize(word: string): string {
  if (/ies$/.test(word) && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(s|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  return /[^su]s$/.test(word) ? word.slice(0, -1) : word;
}

function titleCase(words: readonly string[]): string {
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** "Weekly Sales Report" for a table or column about reports. */
function nameThing(faker: Faker, noun: string): string {
  const { arrayElement } = faker.helpers;
  return `${arrayElement(QUALIFIERS)} ${arrayElement(TOPICS)} ${noun}`;
}

function resolveName({ table, key }: HeuristicInput): ((faker: Faker) => string) | undefined {
  const { tokens, last } = normalizedTableInfo(table);
  if (key === 'name' || key === 'display_name') {
    if (/^(tag|label|keyword|topic)s?$/.test(last)) {
      return (faker) => faker.helpers.arrayElement(TAG_NAMES);
    }
    if (/^roles?$/.test(last)) return (faker) => faker.helpers.arrayElement(ROLE_NAMES);
    if (/^(variant|option)s?$/.test(last)) return (faker) => titleCase([faker.color.human()]);
    if (/^(file|document|attachment|asset)s?$/.test(last)) {
      return (faker) => faker.system.commonFileName();
    }
    if (/^address(es)?$/.test(last)) return (faker) => faker.person.fullName();
    const noun = titleCase(
      tokens.slice(-2).map((t, i, all) => (i === all.length - 1 ? singularize(t) : t)),
    );
    return (faker) => nameThing(faker, noun);
  }
  if (key.endsWith('_name')) {
    const words = key.split('_').slice(0, -1);
    if (words[words.length - 1] === 'original') return (faker) => faker.system.commonFileName();
    return (faker) => nameThing(faker, titleCase(words.slice(-2)));
  }
  return undefined;
}

function findWordList(key: string): readonly string[] | undefined {
  return WORD_LISTS.find(([keys]) => matchesExactOrSuffix(key, keys))?.[1];
}

function resolveText(input: HeuristicInput): ((faker: Faker) => string) | undefined {
  const { key, table } = input;
  const name = resolveName(input);
  if (name) return name;

  const words = findWordList(key);
  if (words) return (faker) => faker.helpers.arrayElement(words);

  if (matchesExactOrSuffix(key, ['domain', 'hostname', 'host'])) {
    return (faker) => faker.internet.domainName();
  }
  if (matchesExactOrSuffix(key, ['favicon', 'issuer'])) return (faker) => faker.internet.url();
  if (matchesExactOrSuffix(key, ['category', 'section'])) {
    return (faker) => faker.commerce.department();
  }
  if (matchesExactOrSuffix(key, ['author'])) return (faker) => faker.person.fullName();
  if (matchesExactOrSuffix(key, ['publisher'])) return (faker) => faker.company.name();
  if (matchesExactOrSuffix(key, ['owner', 'login', 'user'])) {
    return (faker) => faker.internet.username().toLowerCase();
  }
  if (matchesExactOrSuffix(key, ['line1', 'line_1', 'address_line'])) {
    return (faker) => faker.location.streetAddress();
  }
  if (matchesExactOrSuffix(key, ['line2', 'line_2'])) {
    return (faker) => faker.location.secondaryAddress();
  }
  if (matchesExactOrSuffix(key, ['version', 'revision'])) return (faker) => faker.system.semver();
  if (matchesExactOrSuffix(key, ['repository', 'repo'])) {
    return (faker) => `${faker.internet.domainWord()}/${faker.hacker.noun().replace(/\W+/g, '-')}`;
  }
  if (matchesExactOrSuffix(key, ['sha', 'commit', 'sha256'])) {
    return (faker) =>
      faker.string.hexadecimal({
        length: key.endsWith('256') ? 64 : 40,
        prefix: '',
        casing: 'lower',
      });
  }
  if (matchesExactOrSuffix(key, ['code', 'prefix', 'number'])) {
    return (faker) => faker.string.alphanumeric({ length: 8, casing: 'upper' });
  }
  if (key === 'key' && /key|token/.test(normalizedTableInfo(table).joined)) {
    return (faker) => faker.string.alphanumeric(32);
  }
  if (matchesExactOrSuffix(key, ['key', 'identifier'])) {
    return (faker) => `${faker.word.noun()}-${faker.string.numeric(4)}`;
  }
  if (matchesExactOrSuffix(key, ['metadata', 'config', 'settings', 'json', 'options'])) {
    return () => '{}';
  }
  return undefined;
}

type NumberRange = readonly [min: number, max: number];

const INTEGER_RANGES: readonly (readonly [keys: readonly string[], range: NumberRange])[] = [
  [['font_size'], [12, 24]],
  [['size'], [1_024, 10_485_760]],
  [['days'], [1, 90]],
  [['hours'], [1, 24]],
  [
    ['minutes', 'duration', 'timeout', 'interval', 'window'],
    [1, 60],
  ],
  [
    ['usd', 'credits', 'spend', 'earnings'],
    [10, 5_000],
  ],
];

const RATIO_SUFFIXES = [
  'confidence',
  'score',
  'similarity',
  'probability',
  'ratio',
  'rate',
  'threshold',
  'temperature',
];

function resolveNumber(
  { key, column }: HeuristicInput,
  dataType: Extract<ColumnDataType, { kind: 'integer' | 'decimal' }>,
): InferredColumnRule['generate'] | undefined {
  if (dataType.kind === 'decimal') {
    if (column.unique) return undefined;
    const isRatio = matchesExactOrSuffix(key, RATIO_SUFFIXES);
    const preferred = isRatio
      ? { min: 0, max: 1 }
      : key.endsWith('line_height')
        ? { min: 1, max: 2 }
        : { min: 1, max: 100 };
    const scale = dataType.scale ?? 2;
    const bounds = decimalBounds(dataType);
    const range = fitNumericRange(preferred, bounds.min, bounds.max);
    return ({ faker }) => {
      const value = faker.number.float({ ...range, fractionDigits: scale });
      return dataType.asString ? value.toFixed(scale) : value;
    };
  }

  // Identifiers and unique numbers need room; anything else is most likely a small number
  if (column.unique || column.primaryKey || matchesExactOrSuffix(key, ['id'])) return undefined;
  const maxByBytes = dataType.bytes === 1 ? 100 : dataType.bytes === 2 ? 10_000 : 2_147_483_647;
  const max = Math.min(maxByBytes, dataType.max ?? maxByBytes);
  if (/(^|_)(at|timestamp|time)$/.test(key) && dataType.bytes !== 1 && dataType.bytes !== 2) {
    // Unix time: milliseconds only fit in a 64-bit column
    const unit = dataType.bytes === 8 ? 1 : 1_000;
    if (dataType.min === undefined && dataType.max === undefined) {
      return ({ faker, now }) =>
        Math.floor(faker.date.past({ years: 1, refDate: now }).getTime() / unit);
    }
  }
  const known = INTEGER_RANGES.find(([keys]) => matchesExactOrSuffix(key, keys))?.[1];
  const [low, high] = known ?? (key.includes('_per_') ? [1, 10] : [1, 100]);
  const range = fitNumericRange({ min: low, max: high }, dataType.min, max);
  return ({ faker }) => faker.number.int(range);
}

export function resolveCommonHeuristic(input: HeuristicInput): InferredColumnRule | undefined {
  const { dataType } = input.column;
  if (dataType.kind === 'integer' || dataType.kind === 'decimal') {
    const generate = resolveNumber(input, dataType);
    return (
      generate && {
        confidence: 'low',
        source: 'heuristic',
        reason: `likely ${dataType.kind} for "${input.key}"`,
        generate,
      }
    );
  }
  if (dataType.kind !== 'string') return undefined;

  const text = resolveText(input);
  if (!text) return undefined;
  return {
    confidence: 'low',
    source: 'heuristic',
    choices: resolveName(input) ? undefined : findWordList(input.key),
    reason: `likely text for "${input.key}"`,
    generate: ({ faker, attempt }: InferContext) =>
      attempt > 0
        ? applyUniqueSalt(text(faker), attempt, '-', dataType.maxLength)
        : clampString(text(faker), dataType.maxLength),
  };
}
