import type { TableMeta } from '../../schema/types.ts';
import type { HeuristicInput, InferredColumnRule } from './types.ts';
import {
  applyUniqueSalt,
  clampString,
  findSiblingColumn,
  formatEmailWithSalt,
  matchesExactOrSuffix,
  normalizedTableInfo,
  slugify,
} from './utils.ts';

export const ORG_TABLE_NAMES = new Set([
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
  'department',
  'departments',
  'store',
  'stores',
  'shop',
  'shops',
  'supplier',
  'suppliers',
  'club',
  'clubs',
  'squad',
  'squads',
  'group',
  'groups',
]);

export const PERSON_TABLE_NAMES = new Set([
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
  'student',
  'students',
  'participant',
  'participants',
  'attendee',
  'attendees',
  'admin',
  'admins',
  'staff',
  'mentor',
  'mentors',
  'judge',
  'judges',
  'guest',
  'guests',
  'lead',
  'leads',
  'applicant',
  'applicants',
  'candidate',
  'candidates',
]);

export const PRODUCT_TABLE_NAMES = new Set([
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

export const PROJECT_TABLE_NAMES = new Set([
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
  'event',
  'events',
  'workshop',
  'workshops',
  'conference',
  'conferences',
  'meetup',
  'meetups',
  'webinar',
  'webinars',
  'competition',
  'competitions',
  'hackathon',
  'hackathons',
  'contest',
  'contests',
  'task',
  'tasks',
  'issue',
  'issues',
  'ticket',
  'tickets',
  'channel',
  'channels',
  'room',
  'rooms',
]);

const AVATAR_KEYS = [
  'avatar',
  'avatar_url',
  'profile_image',
  'profile_image_url',
  'profile_photo',
  'profile_photo_url',
  'profile_picture',
  'profile_picture_url',
  'headshot_url',
] as const;

const IMAGE_URL_SUFFIXES = [
  'image_url',
  'photo_url',
  'picture_url',
  'thumbnail_url',
  'logo_url',
  'screenshot_url',
  'banner_url',
  'cover_url',
  'icon_url',
  'media_url',
] as const;

const IMAGE_NOUN_KEYS = [
  'image',
  'photo',
  'picture',
  'thumbnail',
  'logo',
  'banner',
  'cover',
  'screenshot',
] as const;

const PHONE_SUFFIXES = [
  'phone',
  'phone_number',
  'mobile',
  'mobile_number',
  'telephone',
  'whatsapp',
] as const;

const PERSON_NAME_KEYS = [
  'customer_name',
  'buyer_name',
  'seller_name',
  'owner_name',
  'contact_name',
  'member_name',
  'leader_name',
  'author_name',
  'recipient_name',
  'sender_name',
  'assignee_name',
  'creator_name',
  'reviewer_name',
  'manager_name',
  'employee_name',
  'student_name',
  'patient_name',
  'client_name',
] as const;

const PRODUCT_NAME_KEYS = [
  'product_name',
  'item_name',
  'package_name',
  'service_name',
  'category_name',
] as const;

function isPersonTable(table: TableMeta): boolean {
  const { joined, last } = normalizedTableInfo(table);
  return PERSON_TABLE_NAMES.has(joined) || PERSON_TABLE_NAMES.has(last);
}

function resolveTableAwareNameRule(
  table: TableMeta,
  maxLength?: number,
): InferredColumnRule | undefined {
  const { joined, last } = normalizedTableInfo(table);

  if (ORG_TABLE_NAMES.has(joined) || ORG_TABLE_NAMES.has(last)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware company name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.company.name(), attempt, ' ', maxLength),
    };
  }

  if (PERSON_TABLE_NAMES.has(joined) || PERSON_TABLE_NAMES.has(last)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware person full name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.fullName(), attempt, ' ', maxLength),
    };
  }

  if (PRODUCT_TABLE_NAMES.has(joined) || PRODUCT_TABLE_NAMES.has(last)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware product name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.commerce.productName(), attempt, ' ', maxLength),
    };
  }

  if (PROJECT_TABLE_NAMES.has(joined) || PROJECT_TABLE_NAMES.has(last)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware project name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.company.catchPhrase(), attempt, ' ', maxLength),
    };
  }

  if (last === 'country' || last === 'countries') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware country name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.location.country(), attempt, ' ', maxLength),
    };
  }

  if (last === 'city' || last === 'cities') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `table-aware city name (${table.name})`,
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.location.city(), attempt, ' ', maxLength),
    };
  }

  if (last === 'state' || last === 'states') {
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

export function resolveIdentityHeuristic(
  { table, column, key }: HeuristicInput,
  maxLength?: number,
): InferredColumnRule | undefined {
  if (matchesExactOrSuffix(key, ['first_name', 'given_name'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person first name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.firstName(), attempt, '', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['last_name', 'family_name', 'surname'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person last name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.lastName(), attempt, '', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['full_name', 'display_name'])) {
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
    }
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person full name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.fullName(), attempt, ' ', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['nickname', 'nick_name'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person nickname',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.firstName(), attempt, '_', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['site_name'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'site name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.company.name(), attempt, ' ', maxLength),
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

  if (matchesExactOrSuffix(key, PERSON_NAME_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'person full name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.person.fullName(), attempt, ' ', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, PRODUCT_NAME_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'product name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.commerce.productName(), attempt, ' ', maxLength),
    };
  }

  if (key === 'short_name') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'short display name',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.commerce.product(), attempt, ' ', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['email', 'email_address'])) {
    const isPrimaryEmail =
      key === 'email' || key === 'email_address' || key === 'contact_email' || key === 'work_email';

    if (isPrimaryEmail) {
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

  if (matchesExactOrSuffix(key, ['username', 'user_name', 'handle', 'screen_name'])) {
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
    }

    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'username handle',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.internet.username().toLowerCase(), attempt, '_', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, PHONE_SUFFIXES)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'phone number',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.phone.number(), attempt, '-', maxLength),
    };
  }

  if (
    matchesExactOrSuffix(key, AVATAR_KEYS) ||
    (isPersonTable(table) && (key === 'image' || key === 'photo' || key === 'picture'))
  ) {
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

  if (matchesExactOrSuffix(key, IMAGE_URL_SUFFIXES) || matchesExactOrSuffix(key, IMAGE_NOUN_KEYS)) {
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

  return undefined;
}
