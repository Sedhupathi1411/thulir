import type { Faker } from '@faker-js/faker';
import type { ColumnDataType, ColumnMeta, TableMeta } from '../schema/types.ts';

export type InferenceConfidence = 'high' | 'low';

export type InferenceSource =
  | 'override'
  | 'factory'
  | 'matcher'
  | 'dataset'
  | 'foreign_key'
  | 'enum'
  | 'heuristic'
  | 'sql_fallback';

export type BuiltinInferenceSource = 'foreign_key' | 'enum' | 'heuristic' | 'sql_fallback';

export interface InferContext {
  readonly faker: Faker;
  readonly now: Date;
  readonly row: Readonly<Record<string, unknown>>;
  readonly table: TableMeta;
  readonly column: ColumnMeta;
  readonly attempt: number;
}

export interface InferredColumnRule {
  readonly confidence: InferenceConfidence;
  readonly source: BuiltinInferenceSource;
  readonly reason: string;
  readonly generate: (ctx: InferContext) => unknown;
}

const ORG_TABLE_NAMES = new Set([
  'org',
  'orgs',
  'organization',
  'organizations',
  'organisation',
  'organisations',
  'company',
  'companies',
  'team',
  'teams',
  'workspace',
  'workspaces',
  'tenant',
  'tenants',
  'agency',
  'agencies',
  'vendor',
  'vendors',
  'brand',
  'brands',
]);

const PERSON_TABLE_NAMES = new Set([
  'user',
  'users',
  'account',
  'accounts',
  'member',
  'members',
  'customer',
  'customers',
  'employee',
  'employees',
  'person',
  'persons',
  'people',
  'contact',
  'contacts',
  'profile',
  'profiles',
  'author',
  'authors',
  'buyer',
  'buyers',
  'seller',
  'sellers',
]);

const PRODUCT_TABLE_NAMES = new Set([
  'product',
  'products',
  'item',
  'items',
  'plan',
  'plans',
  'package',
  'packages',
  'service',
  'services',
  'subscription',
  'subscriptions',
  'category',
  'categories',
  'collection',
  'collections',
]);

const PROJECT_TABLE_NAMES = new Set([
  'project',
  'projects',
  'repo',
  'repos',
  'repository',
  'repositories',
  'app',
  'apps',
  'application',
  'applications',
  'course',
  'courses',
  'campaign',
  'campaigns',
]);

const LIFECYCLE_STATUS_MAP: Readonly<Record<string, readonly string[]>> = {
  completed_at: ['completed', 'complete', 'done', 'finished', 'closed'],
  shipped_at: ['shipped', 'delivered', 'completed', 'complete'],
  delivered_at: ['delivered', 'completed', 'complete'],
  published_at: ['published', 'live', 'active'],
  canceled_at: ['canceled', 'cancelled'],
  cancelled_at: ['canceled', 'cancelled'],
  paid_at: ['paid', 'settled', 'completed', 'complete'],
  verified_at: ['verified', 'active'],
};

const START_DATE_CANDIDATES = [
  'starts_at',
  'start_date',
  'started_at',
  'begins_at',
  'valid_from',
  'effective_from',
] as const;

const END_DATE_CANDIDATES = new Set([
  'ends_at',
  'end_date',
  'ended_at',
  'expires_at',
  'expiry_date',
  'valid_until',
  'valid_to',
  'due_at',
  'due_date',
]);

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

function normalizedColumnKey(column: ColumnMeta): string {
  const propTokens = normalizeIdentifierTokens(column.propertyName);
  if (propTokens.length > 0) return propTokens.join('_');
  return normalizeIdentifierTokens(column.name).join('_');
}

function findSiblingColumn(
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

function clampString(value: string, maxLength?: number): string {
  if (maxLength !== undefined && maxLength > 0 && value.length > maxLength) {
    return value.slice(0, maxLength);
  }
  return value;
}

function applyUniqueSalt(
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

function slugify(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : 'item';
}

function formatEmailWithSalt(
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

function coerceToDate(value: unknown, fallback: Date): Date {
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

function formatTemporal(date: Date, kind: 'datetime' | 'date'): Date | string {
  return kind === 'date' ? date.toISOString().slice(0, 10) : date;
}

function dateOnOrAfter(base: Date, now: Date, faker: Faker, strictlyAfter: boolean): Date {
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

function generateSqlFallback(dataType: ColumnDataType, ctx: InferContext): unknown {
  const { faker, now, attempt } = ctx;

  switch (dataType.kind) {
    case 'uuid':
      return faker.string.uuid();
    case 'enum':
      return faker.helpers.arrayElement(dataType.variants);
    case 'boolean':
      return faker.datatype.boolean();
    case 'integer': {
      const maxByBytes = dataType.bytes === 1 ? 100 : dataType.bytes === 2 ? 10_000 : 100_000;
      const min = dataType.unsigned ? 0 : 1;
      return faker.number.int({ min, max: maxByBytes });
    }
    case 'decimal': {
      const scale = dataType.scale ?? 2;
      return faker.number.float({ min: 1, max: 10_000, fractionDigits: scale });
    }
    case 'string': {
      const raw = attempt > 0 ? `${faker.word.sample()}_${attempt}` : faker.lorem.words(2);
      return clampString(raw, dataType.maxLength);
    }
    case 'datetime':
      return faker.date.past({ years: 1, refDate: now });
    case 'date':
      return faker.date.past({ years: 1, refDate: now }).toISOString().slice(0, 10);
    case 'time':
      return faker.date.past({ years: 1, refDate: now }).toISOString().slice(11, 19);
    case 'json':
      return { value: faker.word.sample() };
    case 'binary':
      return new Uint8Array([faker.number.int({ min: 0, max: 255 })]);
    case 'array':
      return [generateSqlFallback(dataType.element, ctx)];
    case 'unknown':
      return faker.string.alphanumeric(8);
  }
}

function resolveTemporalHeuristic(
  table: TableMeta,
  column: ColumnMeta,
  key: string,
  kind: 'datetime' | 'date',
): InferredColumnRule | undefined {
  if (column.nullable && (key === 'deleted_at' || key === 'archived_at')) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'nullable soft-delete timestamp defaults to null',
      generate: () => null,
    };
  }

  const lifecycleStates = LIFECYCLE_STATUS_MAP[key];
  if (column.nullable && lifecycleStates) {
    const statusCol = findSiblingColumn(table, column, ['status', 'state']);
    const createdCol = findSiblingColumn(table, column, ['created_at', 'inserted_at']);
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
            return formatTemporal(dateOnOrAfter(base, ctx.now, ctx.faker, false), kind);
          }
          return formatTemporal(ctx.faker.date.recent({ days: 14, refDate: ctx.now }), kind);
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

  if (
    key === 'created_at' ||
    key === 'inserted_at' ||
    key === 'registered_at' ||
    key === 'joined_at'
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'creation timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.past({ years: 1, refDate: now }), kind),
    };
  }

  if (key === 'updated_at' || key === 'modified_at') {
    const createdCol = findSiblingColumn(table, column, ['created_at', 'inserted_at']);
    if (createdCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived >= row.${createdCol.propertyName}`,
        generate: (ctx) => {
          const created = coerceToDate(ctx.row[createdCol.propertyName], ctx.now);
          return formatTemporal(dateOnOrAfter(created, ctx.now, ctx.faker, false), kind);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'update timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.recent({ days: 30, refDate: now }), kind),
    };
  }

  if ((START_DATE_CANDIDATES as readonly string[]).includes(key)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'range start timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.past({ years: 1, refDate: now }), kind),
    };
  }

  if (END_DATE_CANDIDATES.has(key)) {
    const startCol =
      findSiblingColumn(table, column, START_DATE_CANDIDATES) ??
      (key === 'due_at' || key === 'due_date' || key === 'expires_at' || key === 'expiry_date'
        ? findSiblingColumn(table, column, ['created_at'])
        : undefined);
    if (startCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived > row.${startCol.propertyName}`,
        generate: (ctx) => {
          const start = coerceToDate(ctx.row[startCol.propertyName], ctx.now);
          if (kind === 'date') {
            const days = ctx.faker.number.int({ min: 1, max: 30 });
            return formatTemporal(new Date(start.getTime() + days * 86_400_000), 'date');
          }
          const deltaMs = ctx.faker.number.int({ min: 3_600_000, max: 30 * 86_400_000 });
          return formatTemporal(new Date(start.getTime() + deltaMs), 'datetime');
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'range end timestamp',
      generate: ({ faker, now }) =>
        formatTemporal(faker.date.soon({ days: 30, refDate: now }), kind),
    };
  }

  return undefined;
}

function resolveTableAwareNameRule(
  table: TableMeta,
  maxLength?: number,
): InferredColumnRule | undefined {
  const tableTokens = normalizeIdentifierTokens(table.name);
  const lastToken = tableTokens[tableTokens.length - 1] ?? '';
  const joined = tableTokens.join('_');

  if (ORG_TABLE_NAMES.has(joined) || ORG_TABLE_NAMES.has(lastToken)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware company name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.company.name(), attempt, ' ', maxLength),
    };
  }

  if (PERSON_TABLE_NAMES.has(joined) || PERSON_TABLE_NAMES.has(lastToken)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware person full name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.fullName(), attempt, ' ', maxLength),
    };
  }

  if (PRODUCT_TABLE_NAMES.has(joined) || PRODUCT_TABLE_NAMES.has(lastToken)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware product name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.commerce.productName(), attempt, ' ', maxLength),
    };
  }

  if (PROJECT_TABLE_NAMES.has(joined) || PROJECT_TABLE_NAMES.has(lastToken)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware project name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.company.catchPhrase(), attempt, ' ', maxLength),
    };
  }

  if (lastToken === 'country' || lastToken === 'countries') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware country name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.location.country(), attempt, ' ', maxLength),
    };
  }

  if (lastToken === 'city' || lastToken === 'cities') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware city name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.location.city(), attempt, ' ', maxLength),
    };
  }

  if (lastToken === 'state' || lastToken === 'states') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware state name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.location.state(), attempt, ' ', maxLength),
    };
  }

  return undefined;
}

function resolveStringHeuristic(
  table: TableMeta,
  column: ColumnMeta,
  key: string,
  maxLength?: number,
): InferredColumnRule | undefined {
  if (key === 'first_name' || key === 'given_name') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person first name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.firstName(), attempt, '', maxLength),
    };
  }

  if (key === 'last_name' || key === 'family_name' || key === 'surname') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person last name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.lastName(), attempt, '', maxLength),
    };
  }

  if (key === 'full_name' || key === 'display_name') {
    const firstCol = findSiblingColumn(table, column, ['first_name', 'given_name']);
    const lastCol = findSiblingColumn(table, column, ['last_name', 'family_name', 'surname']);
    if (firstCol && lastCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${firstCol.propertyName} + row.${lastCol.propertyName}`,
        generate: ({ row, attempt }) => {
          const full =
            `${String(row[firstCol.propertyName] ?? '')} ${String(row[lastCol.propertyName] ?? '')}`.trim();
          return applyUniqueSalt(full, attempt, ' ', maxLength);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person full name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.fullName(), attempt, ' ', maxLength),
    };
  }

  if (key === 'name') {
    const firstCol = findSiblingColumn(table, column, ['first_name', 'given_name']);
    const lastCol = findSiblingColumn(table, column, ['last_name', 'family_name', 'surname']);
    if (firstCol && lastCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${firstCol.propertyName} + row.${lastCol.propertyName}`,
        generate: ({ row, attempt }) => {
          const full =
            `${String(row[firstCol.propertyName] ?? '')} ${String(row[lastCol.propertyName] ?? '')}`.trim();
          return applyUniqueSalt(full, attempt, ' ', maxLength);
        },
      };
    }
    return resolveTableAwareNameRule(table, maxLength);
  }

  if (
    key === 'email' ||
    key === 'email_address' ||
    key === 'contact_email' ||
    key === 'work_email'
  ) {
    const firstCol = findSiblingColumn(table, column, ['first_name', 'given_name']);
    const lastCol = findSiblingColumn(table, column, ['last_name', 'family_name', 'surname']);
    if (firstCol && lastCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${firstCol.propertyName} + row.${lastCol.propertyName}`,
        generate: ({ row, faker, attempt }) => {
          const first = slugify(String(row[firstCol.propertyName] ?? '')).replace(/-/g, '.');
          const last = slugify(String(row[lastCol.propertyName] ?? '')).replace(/-/g, '.');
          const domain = faker.internet.domainName().toLowerCase();
          return formatEmailWithSalt(`${first}.${last}`, domain, attempt, maxLength);
        },
      };
    }

    const nameCol = findSiblingColumn(table, column, ['full_name', 'display_name', 'name']);
    if (nameCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${nameCol.propertyName}`,
        generate: ({ row, faker, attempt }) => {
          const local = slugify(String(row[nameCol.propertyName] ?? '')).replace(/-/g, '.');
          const domain = faker.internet.domainName().toLowerCase();
          return formatEmailWithSalt(local, domain, attempt, maxLength);
        },
      };
    }

    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'email address',
      generate: ({ faker, attempt }) => {
        const raw = faker.internet.email().toLowerCase();
        const [local = 'user', domain = 'example.com'] = raw.split('@');
        return formatEmailWithSalt(local, domain, attempt, maxLength);
      },
    };
  }

  if (key === 'username' || key === 'user_name' || key === 'handle' || key === 'screen_name') {
    const firstCol = findSiblingColumn(table, column, ['first_name', 'given_name']);
    const lastCol = findSiblingColumn(table, column, ['last_name', 'family_name', 'surname']);
    if (firstCol && lastCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${firstCol.propertyName} + row.${lastCol.propertyName}`,
        generate: ({ row, attempt }) => {
          const first = slugify(String(row[firstCol.propertyName] ?? '')).replace(/-/g, '_');
          const last = slugify(String(row[lastCol.propertyName] ?? '')).replace(/-/g, '_');
          return applyUniqueSalt(`${first}_${last}`, attempt, '_', maxLength);
        },
      };
    }

    const nameCol = findSiblingColumn(table, column, ['full_name', 'display_name', 'name']);
    if (nameCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${nameCol.propertyName}`,
        generate: ({ row, attempt }) => {
          const base = slugify(String(row[nameCol.propertyName] ?? '')).replace(/-/g, '_');
          return applyUniqueSalt(base, attempt, '_', maxLength);
        },
      };
    }

    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'username handle',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.internet.username().toLowerCase(), attempt, '_', maxLength),
    };
  }

  if (key === 'slug' || key === 'url_slug' || key === 'permalink') {
    const sourceCol = findSiblingColumn(table, column, ['name', 'title', 'headline']);
    if (sourceCol) {
      return {
        confidence: 'high',
        source: 'heuristic',
        reason: `derived from row.${sourceCol.propertyName}`,
        generate: ({ row, attempt }) => {
          const base = slugify(String(row[sourceCol.propertyName] ?? ''));
          return applyUniqueSalt(base, attempt, '-', maxLength);
        },
      };
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'URL slug',
      generate: ({ faker, attempt }) => {
        const base = slugify(faker.lorem.words(2));
        return applyUniqueSalt(base, attempt, '-', maxLength);
      },
    };
  }

  if (key === 'title' || key === 'headline' || key === 'subject') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'short title',
      generate: ({ faker, attempt }) => {
        const raw = faker.lorem.sentence({ min: 3, max: 6 }).replace(/\.$/, '');
        return applyUniqueSalt(raw, attempt, ' ', maxLength);
      },
    };
  }

  if (
    key === 'phone' ||
    key === 'phone_number' ||
    key === 'mobile' ||
    key === 'mobile_number' ||
    key === 'telephone'
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'phone number',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.phone.number(), attempt, '-', maxLength),
    };
  }

  if (
    key === 'url' ||
    key === 'website' ||
    key === 'website_url' ||
    key === 'homepage' ||
    key === 'homepage_url' ||
    key === 'link'
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'URL',
      generate: ({ faker, attempt }) => {
        const base = faker.internet.url();
        return applyUniqueSalt(base, attempt, '/', maxLength);
      },
    };
  }

  if (key === 'avatar' || key === 'avatar_url') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'avatar URL',
      generate: ({ faker, attempt }) => {
        const base = faker.image.avatar();
        return attempt > 0
          ? clampString(`${base}?v=${attempt}`, maxLength)
          : clampString(base, maxLength);
      },
    };
  }

  if (key === 'image_url' || key === 'photo_url' || key === 'thumbnail_url' || key === 'logo_url') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'image URL',
      generate: ({ faker, attempt }) => {
        const base = faker.image.url();
        return attempt > 0
          ? clampString(`${base}?v=${attempt}`, maxLength)
          : clampString(base, maxLength);
      },
    };
  }

  if (
    key === 'bio' ||
    key === 'description' ||
    key === 'summary' ||
    key === 'about' ||
    key === 'notes' ||
    key === 'body' ||
    key === 'content'
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'descriptive text',
      generate: ({ faker }) => clampString(faker.lorem.sentences(2), maxLength),
    };
  }

  if (key === 'sku') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'product SKU',
      generate: ({ faker, attempt }) => {
        const base = `SKU-${faker.string.alphanumeric({ length: 8, casing: 'upper' })}`;
        return applyUniqueSalt(base, attempt, '-', maxLength);
      },
    };
  }

  if (key === 'currency' || key === 'currency_code') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'ISO 4217 currency code',
      generate: ({ faker }) => clampString(faker.finance.currencyCode(), maxLength),
    };
  }

  if (key === 'locale' || key === 'language' || key === 'lang') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'locale / language code',
      generate: ({ faker }) => {
        const locales =
          maxLength === 2
            ? ['en', 'de', 'fr', 'es', 'ja', 'hi']
            : ['en-US', 'en-GB', 'en-IN', 'de-DE', 'fr-FR', 'ja-JP'];
        return clampString(faker.helpers.arrayElement(locales), maxLength);
      },
    };
  }

  if (key === 'timezone' || key === 'time_zone' || key === 'tz') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'IANA timezone',
      generate: ({ faker }) => clampString(faker.location.timeZone(), maxLength),
    };
  }

  if (key === 'country_code') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'ISO country code',
      generate: ({ faker }) => clampString(faker.location.countryCode('alpha-2'), maxLength),
    };
  }

  if (key === 'country') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'country name',
      generate: ({ faker }) => clampString(faker.location.country(), maxLength),
    };
  }

  if (key === 'city') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'city name',
      generate: ({ faker }) => clampString(faker.location.city(), maxLength),
    };
  }

  if (key === 'state' || key === 'province' || key === 'region') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'state / region name',
      generate: ({ faker }) => clampString(faker.location.state(), maxLength),
    };
  }

  if (key === 'postal_code' || key === 'zip_code' || key === 'zip' || key === 'pincode') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'postal / zip code',
      generate: ({ faker }) => clampString(faker.location.zipCode(), maxLength),
    };
  }

  if (key === 'address' || key === 'street_address' || key === 'address_line_1') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'street address',
      generate: ({ faker }) => clampString(faker.location.streetAddress(), maxLength),
    };
  }

  if (key === 'ip' || key === 'ip_address') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'IPv4 address',
      generate: ({ faker }) => clampString(faker.internet.ipv4(), maxLength),
    };
  }

  return undefined;
}

/**
 * Resolves the built-in heuristic or SQL type fallback rule for a column.
 * Shared by both runtime datagen and static `inspectSchema` so they never drift.
 */
export function resolveBuiltinRule(table: TableMeta, column: ColumnMeta): InferredColumnRule {
  if (column.foreignKey) {
    return {
      confidence: 'high',
      source: 'foreign_key',
      reason: `FK -> ${column.foreignKey.targetTable}.${column.foreignKey.targetColumn}`,
      generate: (ctx) => (column.nullable ? null : generateSqlFallback(column.dataType, ctx)),
    };
  }

  if (column.autoIncrement) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'DB auto-increment column',
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  if (column.dataType.kind === 'enum') {
    return {
      confidence: 'high',
      source: 'enum',
      reason: `enum(${column.dataType.variants.join(' | ')})`,
      generate: (ctx) => generateSqlFallback(column.dataType, ctx),
    };
  }

  if (column.primaryKey && (column.dataType.kind === 'uuid' || column.dataType.kind === 'string')) {
    const maxLength = column.dataType.kind === 'string' ? column.dataType.maxLength : undefined;
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'primary key deterministic UUID',
      generate: ({ faker }) => clampString(faker.string.uuid(), maxLength),
    };
  }

  if (column.dataType.kind === 'uuid') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'UUID column',
      generate: ({ faker }) => faker.string.uuid(),
    };
  }

  const key = normalizedColumnKey(column);

  if (column.dataType.kind === 'datetime' || column.dataType.kind === 'date') {
    const temporalRule = resolveTemporalHeuristic(table, column, key, column.dataType.kind);
    if (temporalRule) return temporalRule;
  }

  if (column.dataType.kind === 'string') {
    const stringRule = resolveStringHeuristic(table, column, key, column.dataType.maxLength);
    if (stringRule) return stringRule;
  }

  return {
    confidence: 'low',
    source: 'sql_fallback',
    reason: `generic ${column.dataType.kind} fallback`,
    generate: (ctx) => generateSqlFallback(column.dataType, ctx),
  };
}

export function inferColumnValue(table: TableMeta, column: ColumnMeta, ctx: InferContext): unknown {
  return resolveBuiltinRule(table, column).generate(ctx);
}
