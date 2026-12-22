import { describe, expect, it } from 'vitest';
import { checkProductionTarget } from './prod-guard.ts';

describe('checkProductionTarget', () => {
  it('flags production environment variables and branch names', () => {
    expect(checkProductionTarget({ env: { NODE_ENV: 'production' } }).isProduction).toBe(true);
    expect(checkProductionTarget({ env: { VERCEL_ENV: 'production' } }).isProduction).toBe(true);
    expect(checkProductionTarget({ env: { CF_PAGES_BRANCH: 'main' } }).isProduction).toBe(true);
    expect(checkProductionTarget({ env: { NODE_ENV: 'staging' } }).isProduction).toBe(false);
  });

  it('judges the connected database, not unrelated URL variables', () => {
    const env = { DATABASE_URL: 'postgres://u:p@app-prod.example.com/app' };
    const local = { kind: 'local', address: 'localhost/app' } as const;
    expect(checkProductionTarget({ target: local, env }).isProduction).toBe(false);
    expect(
      checkProductionTarget({ target: { kind: 'remote', address: 'app-prod.example.com/app' } })
        .isProduction,
    ).toBe(true);
  });

  it('does not call a managed host production just because it is remote', () => {
    const staging = { kind: 'remote', address: 'ep-cool-123.aws.neon.tech/neondb' } as const;
    expect(checkProductionTarget({ target: staging }).isProduction).toBe(false);
  });

  it('falls back to URL variables when the driver hides its address, without leaking secrets', () => {
    const result = checkProductionTarget({
      target: { kind: 'opaque', address: 'neon-http' },
      env: { DATABASE_URL: 'postgres://admin:hunter2@app-prod.neon.tech/app' },
    });
    expect(result.isProduction).toBe(true);
    expect(result.reasons.join()).not.toMatch(/admin|hunter2/);
  });
});
