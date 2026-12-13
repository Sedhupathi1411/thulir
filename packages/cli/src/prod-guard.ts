export interface ProdGuardInput {
  readonly environment?: string;
  readonly connectionUrl?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ProdGuardResult {
  readonly isProduction: boolean;
  readonly reasons: readonly string[];
}

const ENV_VARS_TO_CHECK = [
  'NODE_ENV',
  'APP_ENV',
  'ENVIRONMENT',
  'VERCEL_ENV',
  'RAILWAY_ENVIRONMENT',
  'CF_PAGES_BRANCH',
] as const;

const URL_ENV_VARS = [
  'DATABASE_URL',
  'POSTGRES_URL',
  'POSTGRES_PRISMA_URL',
  'MYSQL_URL',
  'TURSO_DATABASE_URL',
  'LIBSQL_URL',
  'DB_URL',
] as const;

const PROD_ENV_VALUES = new Set(['prod', 'production', 'live', 'prd']);

const SAFE_LOCAL_HOST_PATTERN =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal|.*\.local)$/i;

const NON_PROD_HINT_PATTERN =
  /(^|[._\-/:])(dev|development|staging|stage|test|testing|local|sandbox|preview)([._\-/:]|$)/i;

const PROD_TOKEN_PATTERN = /(^|[._\-/:])(prod|production|live|prd)([._\-/:]|$)/i;

const MANAGED_CLOUD_DB_HOSTS = [
  '.rds.amazonaws.com',
  '.neon.tech',
  '.supabase.co',
  '.supabase.com',
  '.planetscale.com',
  '.psdb.cloud',
  '.turso.io',
  '.cockroachlabs.cloud',
  '.cloudsql.google.com',
] as const;

function inspectConnectionUrl(label: string, rawUrl: string, reasons: string[]): void {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === ':memory:') return;

  if (trimmed.startsWith('file:')) {
    if (PROD_TOKEN_PATTERN.test(trimmed) && !NON_PROD_HINT_PATTERN.test(trimmed)) {
      reasons.push(`${label} points to a production-named file path`);
    }
    return;
  }

  let hostname = '';
  let pathname = '';
  try {
    const parsed = new URL(trimmed);
    hostname = parsed.hostname.toLowerCase();
    pathname = parsed.pathname.toLowerCase();
  } catch {
    if (PROD_TOKEN_PATTERN.test(trimmed) && !NON_PROD_HINT_PATTERN.test(trimmed)) {
      reasons.push(`${label} contains a production identifier`);
    }
    return;
  }

  if (SAFE_LOCAL_HOST_PATTERN.test(hostname)) {
    return;
  }

  const hostAndPath = `${hostname}${pathname}`;
  if (PROD_TOKEN_PATTERN.test(hostAndPath) && !NON_PROD_HINT_PATTERN.test(hostAndPath)) {
    reasons.push(`${label} hostname/database "${hostAndPath}" looks like production`);
    return;
  }

  const matchedCloud = MANAGED_CLOUD_DB_HOSTS.find((suffix) => hostname.endsWith(suffix));
  if (matchedCloud && !NON_PROD_HINT_PATTERN.test(hostAndPath)) {
    reasons.push(
      `${label} targets managed cloud host "${hostname}" with no dev/staging/test qualifier`,
    );
  }
}

export function checkProductionTarget(input: ProdGuardInput): ProdGuardResult {
  const reasons: string[] = [];
  const env = input.env ?? {};

  if (input.environment) {
    const lower = input.environment.trim().toLowerCase();
    if (PROD_ENV_VALUES.has(lower)) {
      reasons.push(`environment is "${input.environment}"`);
    }
  }

  for (const key of ENV_VARS_TO_CHECK) {
    const raw = env[key];
    if (!raw) continue;
    const lower = raw.trim().toLowerCase();
    if (key === 'CF_PAGES_BRANCH') {
      if (lower === 'main' || lower === 'master' || PROD_ENV_VALUES.has(lower)) {
        reasons.push(`${key}="${raw}"`);
      }
      continue;
    }
    if (PROD_ENV_VALUES.has(lower)) {
      reasons.push(`${key}="${raw}"`);
    }
  }

  if (input.connectionUrl) {
    inspectConnectionUrl('connectionUrl', input.connectionUrl, reasons);
  }

  for (const key of URL_ENV_VARS) {
    const raw = env[key];
    if (raw) {
      inspectConnectionUrl(key, raw, reasons);
    }
  }

  return {
    isProduction: reasons.length > 0,
    reasons,
  };
}
