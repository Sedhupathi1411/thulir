import { describe, expect, it } from 'vitest';
import { decideReset, describeTarget } from './target.ts';

const KIND = Symbol.for('drizzle:entityKind');

function fakeDb(kind: string, client?: unknown): unknown {
  return { session: { constructor: { [KIND]: kind } }, $client: client };
}

describe('describeTarget', () => {
  it('reads host and database from postgres.js, node-postgres and Neon pools', () => {
    expect(
      describeTarget(
        fakeDb('PostgresJsSession', { options: { host: ['db.example.com'], database: 'app' } }),
      ),
    ).toEqual({ kind: 'remote', address: 'db.example.com/app' });
    expect(
      describeTarget(
        fakeDb('NeonSession', {
          options: { connectionString: 'postgres://u:p%40x@EP-x.neon.tech:5432/neondb?ssl=1' },
        }),
      ),
    ).toEqual({ kind: 'remote', address: 'ep-x.neon.tech/neondb' });
    expect(describeTarget(fakeDb('NodePgSession', { host: 'localhost', database: 'app' }))).toEqual(
      { kind: 'local', address: 'localhost/app' },
    );
  });

  it('never leaks credentials', () => {
    const { address } = describeTarget(
      fakeDb('NodePgSession', {
        options: { connectionString: 'postgres://admin:hunter2@db.example.com/app' },
      }),
    );
    expect(address).not.toMatch(/admin|hunter2/);
  });

  it('treats lookalike hosts and hidden host overrides as not local', () => {
    const at = (connectionString: string) =>
      describeTarget(fakeDb('NodePgSession', { options: { connectionString } })).kind;
    expect(at('postgres://u:p@localhost.evil.com/app')).toBe('remote');
    expect(at('postgres://u:p@127.0.0.1.example.com/app')).toBe('remote');
    expect(at('postgres://localhost:x@db.example.com/app')).toBe('remote');
    expect(at('postgres://u:p@localhost/app?host=db.example.com')).toBe('opaque');
    expect(at('postgres://u:p@[::1]:5432/app')).toBe('local');
  });

  it('does not guess for drivers that hide their address', () => {
    expect(describeTarget(fakeDb('SQLiteD1Session', {}))).toEqual({
      kind: 'opaque',
      address: 'd1',
    });
    expect(describeTarget(fakeDb('LibSQLSession', { protocol: 'http' })).kind).toBe('opaque');
    expect(describeTarget(fakeDb('LibSQLSession', { protocol: 'file' })).kind).toBe('local');
    expect(describeTarget(fakeDb('NodePgSession', { options: {} })).kind).toBe('opaque');
    expect(describeTarget({}).kind).toBe('opaque');
  });
});

describe('decideReset', () => {
  const remote = { kind: 'remote', address: 'ep-1.neon.tech/app' } as const;
  const local = { kind: 'local', address: 'localhost/app' } as const;
  const d1 = { kind: 'opaque', address: 'd1' } as const;

  it('allows local databases without extra options', () => {
    expect(decideReset(local, undefined, undefined).allowed).toBe(true);
    expect(decideReset(local, 'local', undefined).allowed).toBe(true);
  });

  it('requires remote and opaque databases to be named', () => {
    expect(decideReset(remote, undefined, undefined)).toMatchObject({ reason: 'unnamed' });
    expect(decideReset(remote, '  ', undefined)).toMatchObject({ reason: 'unnamed' });
    expect(decideReset(d1, undefined, undefined)).toMatchObject({ reason: 'unnamed' });
    expect(decideReset(remote, 'EP-1.neon.tech/app', undefined).allowed).toBe(true);
    expect(decideReset(d1, 'local', undefined).allowed).toBe(true);
  });

  it('refuses when the named target is not the connected one', () => {
    expect(decideReset(remote, 'ep-2.neon.tech/app', undefined)).toMatchObject({
      reason: 'mismatch',
    });
    expect(decideReset(remote, 'local', undefined)).toMatchObject({ reason: 'mismatch' });
    expect(decideReset(local, 'ep-1.neon.tech/app', undefined)).toMatchObject({
      reason: 'mismatch',
    });
  });

  it('accepts listed staging targets by host or full address, without prefix lookalikes', () => {
    expect(decideReset(remote, undefined, { resettable: ['ep-1.neon.tech'] }).allowed).toBe(true);
    expect(decideReset(remote, undefined, { resettable: ['ep-1.neon.tech/app'] }).allowed).toBe(
      true,
    );
    expect(decideReset(remote, undefined, { resettable: ['ep-1.neon.tech/ap'] }).allowed).toBe(
      false,
    );
    expect(decideReset(remote, undefined, { resettable: ['ep-1.neon', ''] }).allowed).toBe(false);
  });

  it('never resets a protected target, whatever else is passed', () => {
    const targets = {
      protected: ['ep-1.neon.tech/app', 'd1-prod'],
      resettable: ['ep-1.neon.tech'],
    };
    expect(decideReset(remote, 'ep-1.neon.tech/app', targets)).toMatchObject({
      reason: 'protected',
    });
    expect(decideReset(d1, 'd1-prod', targets)).toMatchObject({ reason: 'protected' });
    expect(decideReset(d1, 'd1-staging', targets).allowed).toBe(true);
  });
});
