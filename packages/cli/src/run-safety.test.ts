import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeRunCommand, parseCliArgs, runCli } from './index.ts';

const drizzlePkg = path.resolve(import.meta.dirname, '../../drizzle');
const REMOTE = 'ep-cool-1.neon.tech/app';

let dir: string;
let output: string[];

/** A real SQLite file behind a db object that reports whatever address the test asks for. */
async function writeWorkspace(options: { remote?: string; envFile?: string; targets?: unknown }) {
  const dep = (name: string) =>
    JSON.stringify(path.join(drizzlePkg, 'node_modules/drizzle-orm', name, 'index.js'));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(
    path.join(dir, 'src/seed.ts'),
    `
    import { DatabaseSync } from 'node:sqlite';
    import { drizzleNodeSqlite } from ${JSON.stringify(path.join(drizzlePkg, 'tests/node-sqlite.ts'))};
    import { sqliteTable, integer, text } from ${dep('sqlite-core')};
    import { createThulir } from ${JSON.stringify(path.join(drizzlePkg, 'src/index.ts'))};
    ${options.envFile ?? ''}
    const users = sqliteTable('users', { id: integer().primaryKey(), email: text().notNull().unique() });
    const sqlite = new DatabaseSync(${JSON.stringify(path.join(dir, 'app.db'))});
    const proxy = drizzleNodeSqlite(sqlite, { users });
    const session = Object.create(proxy.session, {
      constructor: { value: { [Symbol.for('drizzle:entityKind')]: 'NodePgSession' } },
    });
    const remote = ${JSON.stringify(options.remote ?? null)};
    export const db = remote
      ? new Proxy(proxy, { get: (t, k) =>
          k === '$client' ? { options: { connectionString: 'postgres://u:secret@' + remote } }
          : k === 'transaction' ? undefined
          : k === 'session' ? session
          : Reflect.get(t, k) })
      : proxy;
    export const thulir = createThulir({ schema: { users }, targets: ${JSON.stringify(options.targets ?? null)} ?? undefined });
    export const demo = thulir.defineScenario('demo', (plan) => { plan.add(users); });
    `,
  );
}

function humanRowSurvives(): boolean {
  const sqlite = new DatabaseSync(path.join(dir, 'app.db'));
  const row = sqlite.prepare("SELECT 1 FROM users WHERE email = 'human@example.com'").get();
  sqlite.close();
  return row !== undefined;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'thulir-run-safety-'));
  const sqlite = new DatabaseSync(path.join(dir, 'app.db'));
  sqlite.exec(
    "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE); INSERT INTO users (email) VALUES ('human@example.com')",
  );
  sqlite.close();
  output = [];
  for (const method of ['log', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((msg: unknown) => {
      output.push(String(msg));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('parseCliArgs', () => {
  it('accepts both --flag value and --flag=value', () => {
    expect(parseCliArgs(['run', 'demo', '--mode', 'skipExisting']).mode).toBe('skipExisting');
    expect(parseCliArgs(['run', 'demo', '--mode=skipExisting']).mode).toBe('skipExisting');
  });

  it.each([
    [['run', 'demo', '--mode', 'skipexisting']],
    [['run', 'demo', '--mode=']],
    [['run', 'demo', '--mode']],
    [['run', 'demo', '--dryrun']],
    [['run', 'demo', '--dry-run=true']],
    [['run', 'demo', '-m', 'reset']],
    [['run', 'demo', 'extra']],
    [['run', 'demo', '--json']],
    [['inspect', 'demo']],
    [['constructor']],
  ])('rejects %j', (argv) => {
    expect(() => parseCliArgs(argv)).toThrow();
  });
});

it('shows why the database file failed to load', async () => {
  await writeWorkspace({});
  const entry = path.join(dir, 'src/seed.ts');
  const source = await readFile(entry, 'utf8');
  await writeFile(entry, source.replace('export const db', 'const db'));
  await mkdir(path.join(dir, 'src/db'));
  await writeFile(
    path.join(dir, 'src/db/index.ts'),
    "throw new Error('DATABASE_URL is not set', { cause: new Error('no .env') });",
  );
  expect(await runCli(['run', 'demo', '--mode', 'skipExisting', '--cwd', dir])).toBe(1);
  expect(output.join('\n')).toMatch(
    /src\/db\/index\.ts": DATABASE_URL is not set\nCause: no \.env/,
  );
});

describe('thulir run never clears data by accident', () => {
  const run = (...flags: string[]) => runCli(['run', 'demo', '--cwd', dir, ...flags]);

  it.each([
    [[]],
    [['--mode', 'skipexisting']],
    [['--mode=skipexisting']],
    [['--dryrun', '--mode', 'reset']],
  ])('refuses and keeps data with flags %j', async (flags) => {
    await writeWorkspace({ remote: 'localhost/app' });
    expect(await run(...flags)).toBe(1);
    expect(humanRowSurvives()).toBe(true);
  });

  it('honours --mode=skipExisting', async () => {
    await writeWorkspace({ remote: 'localhost/app' });
    expect(await run('--mode=skipExisting'), output.join('\n')).toBe(0);
    expect(humanRowSurvives()).toBe(true);
  });

  it('resets a local database and lists what it clears', async () => {
    await writeWorkspace({ remote: 'localhost/app' });
    expect(await run('--mode', 'reset')).toBe(0);
    expect(humanRowSurvives()).toBe(false);
    expect(output.join('\n')).toContain('clears all 1 tables');
  });

  it('refuses an unnamed remote reset, then accepts the right name only', async () => {
    await writeWorkspace({ remote: REMOTE });
    expect(await run('--mode', 'reset')).toBe(1);
    expect(output.join('\n')).toContain(`--target ${REMOTE}`);
    expect(output.join('\n')).not.toContain('secret');
    expect(await run('--mode', 'reset', '--target', 'ep-other.neon.tech/app')).toBe(1);
    expect(humanRowSurvives()).toBe(true);
    expect(await run('--mode', 'reset', '--target', REMOTE)).toBe(0);
    expect(humanRowSurvives()).toBe(false);
  });

  it('asks interactively and cancels on any other answer', async () => {
    await writeWorkspace({ remote: REMOTE });
    const reset = (answer: string) =>
      executeRunCommand({
        cwd: dir,
        scenario: 'demo',
        mode: 'reset',
        env: {},
        confirmTarget: async () => answer,
      });
    expect(await reset('')).toBe(1);
    expect(await reset('yes')).toBe(1);
    expect(humanRowSurvives()).toBe(true);
    expect(await reset(REMOTE)).toBe(0);
  });

  it('resets listed staging targets, never protected ones', async () => {
    await writeWorkspace({ remote: REMOTE, targets: { protected: [REMOTE] } });
    expect(await run('--mode', 'reset', '--target', REMOTE, '--allow-prod')).toBe(1);
    expect(humanRowSurvives()).toBe(true);
  });

  it('needs no flag for a listed staging target', async () => {
    await writeWorkspace({ remote: REMOTE, targets: { resettable: [REMOTE] } });
    expect(await run('--mode', 'reset')).toBe(0);
    expect(humanRowSurvives()).toBe(false);
  });

  it('sees production settings that the app loads itself, as dotenv does', async () => {
    vi.stubEnv('APP_ENV', '');
    await writeWorkspace({
      remote: 'localhost/app',
      envFile: "process.env.APP_ENV = 'production';",
    });
    expect(await run('--mode', 'reset')).toBe(1);
    expect(output.join('\n')).toContain('APP_ENV');
    expect(humanRowSurvives()).toBe(true);
  });
});
