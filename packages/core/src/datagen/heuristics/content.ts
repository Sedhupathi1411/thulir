import type { HeuristicInput, InferredColumnRule } from './types.ts';
import { applyUniqueSalt, clampString, matchesExactOrSuffix } from './utils.ts';

const DESCRIPTIVE_SUFFIXES = [
  'bio',
  'description',
  'summary',
  'about',
  'note',
  'notes',
  'body',
  'content',
  'excerpt',
  'comment',
  'message',
  'reason',
  'detail',
  'details',
  'prompt',
] as const;

const APPAREL_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'] as const;

const INSTITUTION_SUFFIXES = [
  'college',
  'university',
  'school',
  'institution',
  'institute',
] as const;

const INSTITUTION_TEMPLATES = [
  (city: string) => `${city} Institute of Technology`,
  (city: string) => `${city} College of Engineering`,
  (city: string) => `University of ${city}`,
  (city: string) => `${city} State University`,
] as const;

const COMMON_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'application/json',
  'text/plain',
] as const;

export function resolveContentHeuristic(
  { key }: HeuristicInput,
  maxLength?: number,
): InferredColumnRule | undefined {
  if (matchesExactOrSuffix(key, ['job_title', 'occupation', 'designation'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'job title',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.jobTitle(), attempt, ' ', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['title', 'headline', 'subject'])) {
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

  if (matchesExactOrSuffix(key, DESCRIPTIVE_SUFFIXES)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'descriptive text',
      generate: ({ faker }) => clampString(faker.lorem.sentences(2), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['sku', 'sku_id'])) {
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

  if (matchesExactOrSuffix(key, ['size', 'apparel_size', 'clothing_size'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'standard item size',
      generate: ({ faker }) => clampString(faker.helpers.arrayElement(APPAREL_SIZES), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['label'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'short human-readable label',
      generate: ({ faker, attempt }) => {
        const raw = `${faker.word.adjective()} ${faker.word.noun()}`;
        const titled = raw.replace(/\b\w/g, (ch) => ch.toUpperCase());
        return applyUniqueSalt(titled, attempt, ' ', maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, ['currency', 'currency_code'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'ISO 4217 currency code',
      generate: ({ faker }) => clampString(faker.finance.currencyCode(), maxLength),
    };
  }

  if (
    matchesExactOrSuffix(key, [
      'company',
      'company_name',
      'organization',
      'org_name',
      'business_name',
      'employer',
    ])
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'company name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.company.name(), attempt, ' ', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['department', 'dept'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'department name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.commerce.department(), attempt, ' ', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, INSTITUTION_SUFFIXES)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'educational institution name',
      generate: ({ faker, attempt }) => {
        const template = faker.helpers.arrayElement(INSTITUTION_TEMPLATES);
        return applyUniqueSalt(template(faker.location.city()), attempt, ' ', maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, ['color', 'hex_color'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'hex color code',
      generate: ({ faker }) => clampString(faker.color.rgb(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['mime', 'mime_type', 'content_type'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'MIME media type',
      generate: ({ faker }) =>
        clampString(faker.helpers.arrayElement(COMMON_MIME_TYPES), maxLength),
    };
  }

  if (
    matchesExactOrSuffix(key, [
      'file_key',
      'object_key',
      'storage_key',
      's3_key',
      'r2_key',
      'asset_key',
      'media_key',
    ])
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'object storage key',
      generate: ({ faker, attempt }) => {
        const ext = faker.helpers.arrayElement(['pdf', 'png', 'jpg']);
        const base = `uploads/${faker.string.uuid()}.${ext}`;
        return applyUniqueSalt(base, attempt, '-', maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, ['filename', 'file_name', 'file'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'file name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.system.commonFileName(), attempt, '_', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['path', 'file_path', 'dir', 'directory', 'folder'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'file / directory path',
      generate: ({ faker, attempt }) => {
        const base = `/${faker.word.noun().toLowerCase()}/${faker.word.noun().toLowerCase()}`;
        return applyUniqueSalt(base, attempt, '-', maxLength);
      },
    };
  }

  if (key === 'version' || key === 'app_version' || key === 'schema_version') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'semantic version',
      generate: ({ faker }) => clampString(faker.system.semver(), maxLength),
    };
  }

  return undefined;
}
