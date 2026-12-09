import { describe, expect, it } from 'vitest';
import {
  deriveCellSeed,
  deriveConnectSeed,
  deriveCountSeed,
  deriveDatasetSeed,
  hashSegments,
} from './hash.ts';

describe('hierarchical deterministic seed derivation', () => {
  it('produces identical seeds for identical inputs', () => {
    const a = deriveCellSeed({
      rootSeed: 'v1',
      rowPath: 'acme-demo/organizations/#0/users/#0',
      table: 'users',
      column: 'email',
    });
    const b = deriveCellSeed({
      rootSeed: 'v1',
      rowPath: 'acme-demo/organizations/#0/users/#0',
      table: 'users',
      column: 'email',
    });

    expect(a).toBe(b);
  });

  it('isolates diverging columns and named groups across git merges', () => {
    const emailSeed = deriveCellSeed({
      rootSeed: 'v1',
      rowPath: 'generated-orgs/organizations/#0/users/#0',
      table: 'users',
      column: 'email',
    });
    const branchACol = deriveCellSeed({
      rootSeed: 'v1',
      rowPath: 'generated-orgs/organizations/#0/users/#0',
      table: 'users',
      column: 'c1',
    });
    const branchBCol = deriveCellSeed({
      rootSeed: 'v1',
      rowPath: 'generated-orgs/organizations/#0/users/#0',
      table: 'users',
      column: 'c2',
    });

    expect(emailSeed).not.toBe(branchACol);
    expect(emailSeed).not.toBe(branchBCol);
    expect(branchACol).not.toBe(branchBCol);
  });

  it('avoids segment concatenation collisions', () => {
    expect(hashSegments(['ab', 'c'])).not.toBe(hashSegments(['a', 'bc']));
  });

  it('derives stable per-parent count seeds', () => {
    const c1 = deriveCountSeed({
      rootSeed: 'v1',
      parentPath: 'generated-orgs/organizations/#0',
      childTable: 'users',
    });
    const c2 = deriveCountSeed({
      rootSeed: 'v1',
      parentPath: 'generated-orgs/organizations/#1',
      childTable: 'users',
    });

    expect(c1).not.toBe(c2);
  });

  it('derives stable per-left-row M:N connect seeds', () => {
    const s1 = deriveConnectSeed({
      rootSeed: 'v1',
      leftRowPath: 'generated-tenants/users/#0',
      joinTable: 'org_memberships',
    });
    const s1Again = deriveConnectSeed({
      rootSeed: 'v1',
      leftRowPath: 'generated-tenants/users/#0',
      joinTable: 'org_memberships',
    });
    const s2 = deriveConnectSeed({
      rootSeed: 'v1',
      leftRowPath: 'generated-tenants/users/#1',
      joinTable: 'org_memberships',
    });

    expect(s1).toBe(s1Again);
    expect(s1).not.toBe(s2);
  });

  it('derives stable row-scoped dataset seeds', () => {
    const r1 = deriveDatasetSeed({
      rootSeed: 'v1',
      rowPath: 'generated-orgs/organizations/#0',
      table: 'organizations',
      datasetName: 'geo',
    });
    const r1Again = deriveDatasetSeed({
      rootSeed: 'v1',
      rowPath: 'generated-orgs/organizations/#0',
      table: 'organizations',
      datasetName: 'geo',
    });
    const r2 = deriveDatasetSeed({
      rootSeed: 'v1',
      rowPath: 'generated-orgs/organizations/#1',
      table: 'organizations',
      datasetName: 'geo',
    });

    expect(r1).toBe(r1Again);
    expect(r1).not.toBe(r2);
  });
});
