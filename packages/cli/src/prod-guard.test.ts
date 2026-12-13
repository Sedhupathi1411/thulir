import { describe, expect, it } from 'vitest';
import { checkProductionTarget } from './prod-guard.ts';

describe('checkProductionTarget', () => {
  it('flags production environment variables and branch names', () => {
    expect(checkProductionTarget({ env: { NODE_ENV: 'production' } }).isProduction).toBe(true);
    expect(checkProductionTarget({ env: { VERCEL_ENV: 'production' } }).isProduction).toBe(true);
    expect(checkProductionTarget({ env: { CF_PAGES_BRANCH: 'main' } }).isProduction).toBe(true);
    expect(checkProductionTarget({ environment: 'prod' }).isProduction).toBe(true);
  });

  it('flags production database URLs and unqualified managed cloud hosts', () => {
    const rdsProd = checkProductionTarget({
      env: { DATABASE_URL: 'postgres://user:pass@app-prod.rds.amazonaws.com:5432/app' },
    });
    expect(rdsProd.isProduction).toBe(true);

    const neonUnqualified = checkProductionTarget({
      connectionUrl: 'postgres://user:pass@ep-cool-123.us-east-2.aws.neon.tech/neondb',
    });
    expect(neonUnqualified.isProduction).toBe(true);
  });

  it('allows localhost, :memory:, and explicitly tagged dev/staging/test targets', () => {
    expect(
      checkProductionTarget({
        env: {
          NODE_ENV: 'development',
          DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/app_dev',
        },
      }),
    ).toEqual({ isProduction: false, reasons: [] });

    expect(
      checkProductionTarget({
        env: {
          NODE_ENV: 'staging',
          DATABASE_URL: 'postgres://user:pass@ep-staging-123.aws.neon.tech/app_staging',
        },
      }),
    ).toEqual({ isProduction: false, reasons: [] });

    expect(
      checkProductionTarget({
        connectionUrl: ':memory:',
        env: { NODE_ENV: 'test' },
      }),
    ).toEqual({ isProduction: false, reasons: [] });
  });
});
