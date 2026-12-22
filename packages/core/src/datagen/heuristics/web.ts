import type { TableMeta } from '../../schema/types.ts';
import type { HeuristicInput, InferredColumnRule } from './types.ts';
import {
  applyUniqueSalt,
  clampString,
  findSiblingColumn,
  matchesExactOrSuffix,
  normalizedTableInfo,
  slugify,
} from './utils.ts';

const AUTH_TABLE_NAMES = new Set([
  'account',
  'accounts',
  'oauth_account',
  'oauth_accounts',
  'session',
  'sessions',
  'verification',
  'verifications',
  'verification_token',
  'verification_tokens',
  'auth',
  'identity',
  'identities',
  'api_key',
  'api_keys',
]);

const VERIFICATION_TABLE_NAMES = new Set([
  'verification',
  'verifications',
  'verification_token',
  'verification_tokens',
]);

const URL_SUFFIXES = ['url', 'uri', 'website', 'homepage', 'link', 'href', 'endpoint'] as const;

const STRIPE_ID_PREFIXES: Readonly<
  Record<string, { readonly prefix: string; readonly len: number }>
> = {
  stripe_customer_id: { prefix: 'cus_', len: 14 },
  stripe_subscription_id: { prefix: 'sub_', len: 14 },
  stripe_product_id: { prefix: 'prod_', len: 14 },
  stripe_price_id: { prefix: 'price_', len: 14 },
  stripe_payment_intent_id: { prefix: 'pi_', len: 24 },
  stripe_invoice_id: { prefix: 'in_', len: 14 },
  stripe_charge_id: { prefix: 'ch_', len: 14 },
  stripe_checkout_session_id: { prefix: 'cs_test_', len: 24 },
  stripe_session_id: { prefix: 'cs_test_', len: 24 },
  stripe_account_id: { prefix: 'acct_', len: 16 },
  stripe_event_id: { prefix: 'evt_', len: 24 },
};

const TOKEN_SUFFIXES = [
  'token',
  'secret',
  'api_key',
  'access_key',
  'secret_key',
  'private_key',
  'public_key',
] as const;

const PASSWORD_KEYS = [
  'password',
  'password_hash',
  'hashed_password',
  'passphrase',
  'passwd',
] as const;

const TRANSACTION_ID_SUFFIXES = [
  'transaction_id',
  'txn_id',
  'tx_id',
  'payment_id',
  'charge_id',
  'receipt_id',
  'receipt_no',
  'invoice_number',
  'invoice_no',
  'order_number',
  'order_no',
  'bill_no',
  'po_number',
  'po_no',
  'tracking_number',
  'tracking_no',
  'reference_id',
] as const;

const ACTOR_BY_KEYS = [
  'created_by',
  'updated_by',
  'deleted_by',
  'approved_by',
  'rejected_by',
  'asked_by',
  'changed_by',
  'held_by',
  'assigned_by',
  'verified_by',
  'published_by',
  'cancelled_by',
  'canceled_by',
  'reviewed_by',
  'submitted_by',
  'uploaded_by',
  'invited_by',
] as const;

const OAUTH_PROVIDERS = ['google', 'github', 'credential'] as const;
const OIDC_ISSUERS = [
  'https://accounts.google.com',
  'https://github.com',
  'https://appleid.apple.com',
] as const;

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function isAuthTable(table: TableMeta): boolean {
  const { joined, last } = normalizedTableInfo(table);
  return AUTH_TABLE_NAMES.has(joined) || AUTH_TABLE_NAMES.has(last) || joined.includes('oauth');
}

function isVerificationTable(table: TableMeta): boolean {
  const { joined, last } = normalizedTableInfo(table);
  return VERIFICATION_TABLE_NAMES.has(joined) || VERIFICATION_TABLE_NAMES.has(last);
}

export function resolveWebHeuristic(
  { table, column, key }: HeuristicInput,
  maxLength?: number,
): InferredColumnRule | undefined {
  if (matchesExactOrSuffix(key, ['slug', 'url_slug', 'permalink'])) {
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

  if (matchesExactOrSuffix(key, URL_SUFFIXES)) {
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

  if (matchesExactOrSuffix(key, ['ip', 'ip_address'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'IPv4 address',
      generate: ({ faker }) => clampString(faker.internet.ipv4(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['user_agent'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'HTTP User-Agent string',
      generate: ({ faker }) => clampString(faker.internet.userAgent(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, TOKEN_SUFFIXES)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'opaque auth/API token',
      generate: ({ faker, attempt }) => {
        const tokenLen = maxLength !== undefined && maxLength > 0 ? Math.min(32, maxLength) : 32;
        const base = faker.string.alphanumeric(tokenLen);
        return applyUniqueSalt(base, attempt, '_', maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, PASSWORD_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'password hash placeholder',
      generate: ({ faker }) => {
        const salt = faker.string.hexadecimal({ length: 16, prefix: '', casing: 'lower' });
        const digest = faker.string.hexadecimal({ length: 48, prefix: '', casing: 'lower' });
        return clampString(`${salt}:${digest}`, maxLength);
      },
    };
  }

  if (
    (key === 'provider_id' && !findSiblingColumn(table, column, ['provider'])) ||
    key === 'auth_provider' ||
    key === 'oauth_provider' ||
    (isAuthTable(table) && key === 'provider')
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'auth provider identifier',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.helpers.arrayElement(OAUTH_PROVIDERS), attempt, '_', maxLength),
    };
  }

  if (key === 'oidc_issuer' || (isAuthTable(table) && key === 'issuer')) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'OIDC issuer URL',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.helpers.arrayElement(OIDC_ISSUERS), attempt, '/', maxLength),
    };
  }

  if (key === 'oauth_scope' || (isAuthTable(table) && (key === 'scope' || key === 'scopes'))) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'OAuth scope list',
      generate: () => clampString('openid profile email', maxLength),
    };
  }

  if (isVerificationTable(table) && key === 'identifier') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'verification identifier (email)',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.internet.email().toLowerCase(), attempt, '.', maxLength),
    };
  }

  if (isVerificationTable(table) && key === 'value') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'verification token value',
      generate: ({ faker, attempt }) => {
        const tokenLen = maxLength !== undefined && maxLength > 0 ? Math.min(32, maxLength) : 32;
        return applyUniqueSalt(faker.string.alphanumeric(tokenLen), attempt, '_', maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, TRANSACTION_ID_SUFFIXES) || key.endsWith('_ref')) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'transaction reference ID',
      generate: ({ faker, attempt }) => {
        const prefix = key.endsWith('_ref') ? 'REF' : 'TXN';
        const base = `${prefix}-${faker.string.alphanumeric({ length: 12, casing: 'upper' })}`;
        return applyUniqueSalt(base, attempt, '-', maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, ACTOR_BY_KEYS)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'actor identifier (email)',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.internet.email().toLowerCase(), attempt, '.', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['code_challenge_method'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'OAuth PKCE challenge method',
      generate: () => clampString('S256', maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['code_challenge'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'OAuth PKCE code challenge',
      generate: ({ faker, attempt }) =>
        applyUniqueSalt(faker.string.alphanumeric(43), attempt, '_', maxLength),
    };
  }

  if (key === 'method' || matchesExactOrSuffix(key, ['http_method', 'request_method'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'HTTP method',
      generate: ({ faker }) => clampString(faker.helpers.arrayElement(HTTP_METHODS), maxLength),
    };
  }

  if (key.endsWith('_hash') || key === 'hash' || matchesExactOrSuffix(key, ['fingerprint'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'SHA-256 hex digest',
      generate: ({ faker, attempt }) => {
        const digestLen = maxLength !== undefined && maxLength > 0 ? Math.min(64, maxLength) : 64;
        const base = faker.string.hexadecimal({
          length: digestLen,
          prefix: '',
          casing: 'lower',
        });
        return applyUniqueSalt(base, attempt, '', maxLength);
      },
    };
  }

  const stripeSpec = STRIPE_ID_PREFIXES[key];
  if (stripeSpec) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: `Stripe identifier (${stripeSpec.prefix}*)`,
      generate: ({ faker, attempt }) => {
        const base = `${stripeSpec.prefix}${faker.string.alphanumeric(stripeSpec.len)}`;
        return applyUniqueSalt(base, attempt, '_', maxLength);
      },
    };
  }

  // Non-FK string `*_id` columns (foreign keys and primary keys are already handled before string heuristics)
  if (key.endsWith('_id') && key !== 'sku_id') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'external string identifier',
      generate: ({ faker, attempt }) => {
        const idLen = maxLength !== undefined && maxLength > 0 ? Math.min(16, maxLength) : 16;
        return applyUniqueSalt(faker.string.alphanumeric(idLen), attempt, '_', maxLength);
      },
    };
  }

  return undefined;
}
