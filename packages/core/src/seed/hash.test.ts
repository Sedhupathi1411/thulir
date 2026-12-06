import { describe, expect, it } from 'vitest';
import { deriveCellSeed, deriveCountSeed, hashSegments } from './hash.ts';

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
});
