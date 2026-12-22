import type { DatabaseTarget } from '@thulir/drizzle';

export interface ProdGuardInput {
  /** The database the loaded `db` is connected to. */
  readonly target?: DatabaseTarget;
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

const NON_PROD_HINT_PATTERN =
  /(^|[._\-/:])(dev|development|staging|stage|test|testing|local|sandbox|preview)([._\-/:]|$)/i;

const PROD_TOKEN_PATTERN = /(^|[._\-/:])(prod|production|live|prd)([._\-/:]|$)/i;

function looksLikeProduction(value: string): boolean {
  return PROD_TOKEN_PATTERN.test(value) && !NON_PROD_HINT_PATTERN.test(value);
}

/** Host and path only, so credentials never reach the output. */
function redactUrl(rawUrl: string): string {
  try {
    const { hostname, pathname } = new URL(rawUrl.trim());
    return `${hostname}${pathname}`.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Looks for signs that this run would touch production. A remote database is not a sign by itself:
 * staging is usually remote too, which is why `reset` asks for the target by name instead.
 */
export function checkProductionTarget(input: ProdGuardInput): ProdGuardResult {
  const reasons: string[] = [];
  const env = input.env ?? {};

  for (const key of ENV_VARS_TO_CHECK) {
    const value = env[key]?.trim().toLowerCase();
    if (!value) continue;
    const isMainPagesBranch = key === 'CF_PAGES_BRANCH' && (value === 'main' || value === 'master');
    if (PROD_ENV_VALUES.has(value) || isMainPagesBranch) {
      reasons.push(`${key}="${env[key]}"`);
    }
  }

  if (input.target?.kind === 'remote' && looksLikeProduction(input.target.address)) {
    reasons.push(`the database "${input.target.address}" is named like production`);
  }

  // The driver hides its address, so the usual URL variables are the best evidence available
  if (input.target?.kind === 'opaque') {
    for (const key of URL_ENV_VARS) {
      const address = redactUrl(env[key] ?? '');
      if (address && looksLikeProduction(address)) {
        reasons.push(`${key} points at "${address}", which is named like production`);
      }
    }
  }

  return { isProduction: reasons.length > 0, reasons };
}
