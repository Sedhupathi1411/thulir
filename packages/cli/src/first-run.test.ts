import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unloadEnvFiles } from './env.ts';
import { runCli } from './index.ts';

const drizzlePkg = path.resolve(import.meta.dirname, '../../drizzle');
const VARIABLE = 'THULIR_TEST_DB_FILE';

let dir: string;
let output: string[];
const shown = () => output.join('\n');
const run = (...args: string[]) => runCli([...args, '--cwd', dir]);
/** In its own process, because Vitest loads modules its own way and skips the CLI's import hooks. */
const runInNode = (...args: string[]) =>
  new Promise<number>((resolve) => {
    const cli = JSON.stringify(path.resolve(import.meta.dirname, 'index.ts'));
    const argv = JSON.stringify([...args, '--cwd', dir]);
    const code = `import { runCli } from ${cli}; process.exit(await runCli(${argv}));`;
    execFile(process.execPath, ['--input-type=module', '-e', code], (err, stdout, stderr) => {
      output.push(stdout, stderr);
      resolve(err ? 1 : 0);
    });
  });
const write = async (file: string, content: string) => {
  await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await writeFile(path.join(dir, file), content);
};

/** A shop whose `db` reads its file name from the environment, like most apps do. */
async function writeShop(options: { scenarios?: string; before?: string; exportThulir?: boolean }) {
  const sqliteCore = path.join(drizzlePkg, 'node_modules/drizzle-orm/sqlite-core/index.js');
  await write(
    'src/seed.ts',
    `
    ${options.before ?? ''}
    import path from 'node:path';
    import { DatabaseSync } from 'node:sqlite';
    import { drizzleNodeSqlite } from ${JSON.stringify(path.join(drizzlePkg, 'tests/node-sqlite.ts'))};
    import { sqliteTable, integer, text } from ${JSON.stringify(sqliteCore)};
    import { createThulir } from ${JSON.stringify(path.join(drizzlePkg, 'src/index.ts'))};
    const products = sqliteTable('products', { id: text().primaryKey(), name: text().notNull() });
    const items = sqliteTable('items', {
      id: text().primaryKey(),
      sku: text().notNull().unique(),
      productId: text().notNull().references(() => products.id),
    });
    const file = process.env.${VARIABLE};
    if (!file) throw new Error('${VARIABLE} is not set');
    const sqlite = new DatabaseSync(path.join(${JSON.stringify(dir)}, file));
    export const db = drizzleNodeSqlite(sqlite, { products, items });
    ${options.exportThulir === false ? '' : 'export '}const thulir = createThulir({ schema: { products, items } });
    export const demo = thulir.defineScenario('demo', (plan) => { plan.addMany(items, 4); });
    ${options.scenarios ?? ''}
    `,
  );
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'thulir-first-run-'));
  output = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((msg: unknown) => {
      output.push(String(msg));
    });
  }
});

afterEach(async () => {
  unloadEnvFiles();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function createTables(): void {
  const sqlite = new DatabaseSync(path.join(dir, 'app.db'));
  sqlite.exec(
    'CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE items (id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, productId TEXT NOT NULL REFERENCES products(id))',
  );
  sqlite.close();
}

it('loads files that import a type without the type keyword, and reports errors at the right line', async () => {
  await writeShop({ before: "import { connect } from './connect'; connect('app.db');" });
  const connect = (body: string) => `import {
  DatabaseSync,
  SQLTagStore,
} from 'node:sqlite';

interface Options {
  readonly store?: SQLTagStore;
}

export function connect(file: string, _options: Options = {}): typeof DatabaseSync {
  ${body}
}
`;
  await write('src/connect.ts', connect('return DatabaseSync;'));
  createTables();
  vi.stubEnv(VARIABLE, 'app.db');
  expect(await runInNode('run', 'demo', '--mode', 'append'), shown()).toBe(0);

  await write('src/connect.ts', connect("throw new Error('no connection');"));
  expect(await runInNode('list')).toBe(1);
  expect(shown()).toContain('no connection\nAt: src/connect.ts:11:9');
});

it('works in a project that npm init marked as commonjs', async () => {
  vi.stubEnv(VARIABLE, 'app.db');
  await writeShop({ before: "import { label } from './label'; void label;" });
  await write('src/label.ts', "export const label: string = 'a';");
  await write('package.json', '{ "type": "commonjs" }');
  createTables();
  expect(await runInNode('run', 'demo', '--mode', 'append'), shown()).toBe(0);
});

describe('.env files', () => {
  it('are read, with .env.local before .env', async () => {
    await writeShop({});
    await write('.env', `${VARIABLE}=wrong.db`);
    await write('.env.local', `${VARIABLE}=app.db`);
    createTables();
    expect(await run('run', 'demo', '--mode', 'append'), shown()).toBe(0);
    expect(shown()).toContain('Environment: .env.local, .env');
  });

  it('never replace a variable that is already set', async () => {
    vi.stubEnv(VARIABLE, 'app.db');
    await writeShop({});
    await write('.env', `${VARIABLE}=wrong.db`);
    createTables();
    expect(await run('run', 'demo', '--mode', 'append'), shown()).toBe(0);
  });

  it.each([
    ['dotenv', "import 'dotenv/config';"],
    ['process.loadEnvFile', 'IMPORT_ENV'],
  ])('are left to a project that uses %s', async (_, before) => {
    await write(
      'node_modules/dotenv/package.json',
      '{"name":"dotenv","exports":{"./config":"./config.js"}}',
    );
    // Like the real one, it keeps variables that are already set
    await write('node_modules/dotenv/config.js', `process.env.${VARIABLE} ??= 'app.db';`);
    await write(
      'src/env.ts',
      `process.loadEnvFile(${JSON.stringify(path.join(dir, '.env.staging'))});`,
    );
    await write('.env.staging', `${VARIABLE}=app.db`);
    await write('.env', `${VARIABLE}=wrong.db`);
    await writeShop({ before: before === 'IMPORT_ENV' ? "import './env.ts';" : before });
    createTables();
    expect(await runInNode('run', 'demo', '--mode', 'append'), shown()).toBe(0);
    expect(shown()).not.toContain('Environment:');
  });
});

describe('mistakes are explained without a stack trace', () => {
  afterEach(() => {
    expect(shown()).not.toMatch(/\n\s+at /);
  });

  it('no seed file', async () => {
    expect(await run('run', 'demo', '--dry-run')).toBe(1);
    expect(shown()).toContain('Create src/seed.ts');
  });

  it('a missing environment variable', async () => {
    await writeShop({});
    expect(await runInNode('run', 'demo', '--dry-run')).toBe(1);
    expect(shown()).toContain(`${VARIABLE} is not set`);
    expect(shown()).toMatch(/At: src\/seed\.ts:\d+/);
    expect(shown()).toContain('there is no .env');
  });

  it('thulir not exported', async () => {
    vi.stubEnv(VARIABLE, 'app.db');
    await writeShop({ exportThulir: false });
    expect(await run('run', 'demo', '--dry-run')).toBe(1);
    expect(shown()).toContain('"src/seed.ts" does not export your Thulir instance');
  });

  it('an unknown scenario, even before --mode', async () => {
    vi.stubEnv(VARIABLE, 'app.db');
    await writeShop({});
    expect(await run('run', 'nope')).toBe(1);
    expect(shown()).toContain('Scenario "nope" not found. Available scenarios: demo');
  });

  it('tables that do not exist, and rows that already do', async () => {
    vi.stubEnv(VARIABLE, 'app.db');
    await writeShop({});
    expect(await run('run', 'demo', '--mode', 'append')).toBe(1);
    expect(shown()).toContain('Create the tables first');
    createTables();
    expect(await run('run', 'demo', '--mode', 'append')).toBe(0);
    expect(await run('run', 'demo', '--mode', 'append')).toBe(1);
    expect(shown()).toContain('Use --mode skipExisting');
    expect(shown()).not.toContain('params:');
  });
});

describe('plan problems show up before anything is written', () => {
  const broken = `
    export const typo = thulir.defineScenario('typo', (plan) => { plan.add(items, { skuu: 'a' }); });
    export const empty = thulir.defineScenario('empty', (plan) => { plan.add(items, { sku: null }); });
    export const computed = thulir.defineScenario('computed', (plan) => { plan.add(items, { sku: () => null }); });
    export const twice = thulir.defineScenario('twice', (plan) => { plan.addMany(items, 2, { sku: 'a' }); });
    export const parent = thulir.defineScenario('parent', (plan) => {
      const item = plan.add(items);
      plan.group('more', () => plan.add(items, { productId: item }));
    });`;

  it.each([
    ['typo', 'has no column "skuu"'],
    ['empty', '"items.sku" is required, but the plan sets it to null'],
    ['computed', '"items.sku" is required, but would be null'],
    ['twice', '"items.sku" must be unique, but more than one row would have "a"'],
    ['parent', '"items.productId" needs a "products" row, but the plan gives it a row of "items"'],
  ])('%s', async (scenario, message) => {
    vi.stubEnv(VARIABLE, 'app.db');
    await writeShop({ scenarios: broken });
    expect(await run('run', scenario, '--dry-run')).toBe(1);
    expect(shown().replaceAll('Column "', '"')).toContain(message);
    output = [];
    expect(await run('validate', scenario)).toBe(1);
    expect(shown().replaceAll('Column "', '"')).toContain(message);
  });

  it('allows repeated values with skipExisting, which leaves the extra rows out', async () => {
    vi.stubEnv(VARIABLE, 'app.db');
    await writeShop({ scenarios: broken });
    expect(await run('run', 'twice', '--dry-run', '--mode', 'skipExisting'), shown()).toBe(0);
  });
});

it('lists scenarios, and says which parents it added by itself', async () => {
  vi.stubEnv(VARIABLE, 'app.db');
  await writeShop({});
  expect(await run('list')).toBe(0);
  expect(output).toEqual(['demo']);
  expect(await run('run', 'demo', '--dry-run')).toBe(0);
  expect(shown()).toContain('would write 5 rows. Nothing was changed.');
  expect(shown()).toMatch(/items +4 to add/);
  expect(shown()).toContain('products: 1 row, shared by 4 items');

  createTables();
  expect(await run('run', 'demo', '--mode', 'skipExisting')).toBe(0);
  output = [];
  expect(await run('run', 'demo', '--mode', 'skipExisting')).toBe(0);
  expect(shown()).toMatch(/products +1 already there/);
  expect(shown()).not.toContain('shared by');
});
