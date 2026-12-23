import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  executeInspectCommand,
  executeRunCommand,
  executeValidateCommand,
  loadWorkspace,
  runCli,
} from './index.ts';

const execFileAsync = promisify(execFile);

const EXAMPLE_CWD = path.resolve(import.meta.dirname, '../../../examples/hono-drizzle');

describe('@thulir/cli — loader & commands against examples/hono-drizzle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads workspace, auto-discovers ./factories and ./scenarios, and registers factories', async () => {
    const ws = await loadWorkspace(EXAMPLE_CWD);
    expect(ws.factories.map((f) => f.tableName).sort()).toEqual(['tasks', 'users']);
    expect(ws.scenarios.has('app')).toBe(true);
    expect(ws.scenarios.has('local-dev')).toBe(true);
    expect(ws.scenarios.has('staging')).toBe(true);
    expect(ws.db).toBeDefined();
  });

  it('runs inspect in table, --low-only, and --json modes', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });

    const tableCode = await executeInspectCommand({ cwd: EXAMPLE_CWD });
    expect(tableCode).toBe(0);
    expect(logs.join('\n')).toContain('organizations');
    expect(logs.join('\n')).toContain('org-geo');

    logs.length = 0;
    const jsonCode = await executeInspectCommand({ cwd: EXAMPLE_CWD, json: true, lowOnly: true });
    expect(jsonCode).toBe(0);
    const parsed = JSON.parse(logs[0] ?? '{}') as {
      totalColumns: number;
      lowConfidenceColumns: unknown[];
    };
    expect(parsed.totalColumns).toBeGreaterThan(10);
    expect(Array.isArray(parsed.lowConfidenceColumns)).toBe(true);
  });

  it('validates all scenarios and pre-DB 1-row-per-table resolution cleanly', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });

    const code = await executeValidateCommand({ cwd: EXAMPLE_CWD });
    expect(code).toBe(0);
    expect(logs.join('\n')).toContain('Validation passed');
  });

  it('catches CellCycleError during pre-DB validate in an isolated fixture workspace', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'thulir-cli-cycle-'));
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((msg: unknown) => {
      errors.push(String(msg));
    });

    try {
      const drizzleEntry = path.resolve(import.meta.dirname, '../../drizzle/src/index.ts');
      const sqliteCore = path.resolve(
        import.meta.dirname,
        '../../drizzle/node_modules/drizzle-orm/sqlite-core/index.js',
      );
      await writeFile(
        path.join(tmpDir, 'seed.ts'),
        `
        import { sqliteTable, text } from ${JSON.stringify(sqliteCore)};
        import { createThulir, defineFactory } from ${JSON.stringify(drizzleEntry)};

        const users = sqliteTable('users', {
          id: text('id').primaryKey(),
          firstName: text('first_name').notNull(),
          lastName: text('last_name').notNull(),
          email: text('email').notNull(),
        });

        const cyclicUsers = defineFactory(users, {
          columns: {
            firstName: ({ row }) => String(row.email).split('@')[0] ?? 'x',
          },
        });

        export const thulir = createThulir({
          schema: { users },
          factories: [cyclicUsers],
        });
        `,
      );

      const code = await executeValidateCommand({ cwd: tmpDir });
      expect(code).toBe(1);
      expect(errors.join('\n')).toContain('CELL_CYCLE');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes dry-run and run commands (enforcing prod-guard unless --allow-prod)', async () => {
    const logs: string[] = [];
    const errors: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    vi.spyOn(console, 'error').mockImplementation((msg: unknown) => {
      errors.push(String(msg));
    });

    const dryCode = await runCli([
      'run',
      'local-dev',
      '--dry-run',
      '--show-samples',
      '--cwd',
      EXAMPLE_CWD,
    ]);
    expect(dryCode).toBe(0);
    expect(logs.join('\n')).toContain('Dry run of "local-dev"');
    expect(logs.join('\n')).toContain('sample:');

    // --dry-run safely skips prod-guard since no DB writes occur
    const prodDryCode = await executeRunCommand({
      cwd: EXAMPLE_CWD,
      scenario: 'local-dev',
      dryRun: true,
      env: { NODE_ENV: 'production' },
    });
    expect(prodDryCode).toBe(0);

    // Production guard blocks without --allow-prod
    const blockedCode = await executeRunCommand({
      cwd: EXAMPLE_CWD,
      scenario: 'local-dev',
      mode: 'reset',
      env: { NODE_ENV: 'production' },
    });
    expect(blockedCode).toBe(1);
    expect(errors.join('\n')).toContain('--allow-prod');

    // Succeeds against local env (writes to example's in-memory SQLite DB)
    logs.length = 0;
    const okCode = await executeRunCommand({
      cwd: EXAMPLE_CWD,
      scenario: 'local-dev',
      mode: 'reset',
      env: { NODE_ENV: 'development' },
    });
    expect(okCode).toBe(0);
    expect(logs.join('\n')).toContain('Seeded "local-dev"');
  });

  it('supports zero-config inspect via drizzle.config.ts, --schema, and bundler-style extensionless TS imports', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'thulir-cli-zero-config-'));
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });

    try {
      const sqliteCore = path.resolve(
        import.meta.dirname,
        '../../drizzle/node_modules/drizzle-orm/sqlite-core/index.js',
      );
      await mkdir(path.join(tmpDir, 'src/db/schema'), { recursive: true });
      await writeFile(
        path.join(tmpDir, 'src/db/schema/users.ts'),
        `
        import { sqliteTable, text } from ${JSON.stringify(sqliteCore)};
        export const users = sqliteTable('users', {
          id: text('id').primaryKey(),
          email: text('email').notNull(),
          createdAt: text('created_at').notNull(),
        });
        `,
      );
      // Bundler-style extensionless relative export (no .ts suffix)
      await writeFile(path.join(tmpDir, 'src/db/schema/index.ts'), `export * from './users';\n`);
      await writeFile(
        path.join(tmpDir, 'drizzle.config.ts'),
        `export default { schema: './src/db/schema/index.ts', dialect: 'sqlite' };\n`,
      );
      // Pre-existing non-Thulir legacy seed.ts with top-level side effects MUST NOT be executed
      await writeFile(
        path.join(tmpDir, 'seed.ts'),
        `throw new Error('Legacy non-Thulir seed.ts must never be executed by thulir inspect');\n`,
      );

      // 1. Auto-detect drizzle.config.ts without executing legacy seed.ts
      const autoCode = await runCli(['inspect', '--json', '--cwd', tmpDir]);
      expect(autoCode).toBe(0);
      const autoReport = JSON.parse(logs[0] ?? '{}') as {
        totalColumns: number;
        highConfidenceCount: number;
        lowConfidenceCount: number;
      };
      expect(autoReport.totalColumns).toBe(3);
      expect(autoReport.highConfidenceCount).toBe(3);
      expect(autoReport.lowConfidenceCount).toBe(0);

      // 2. Explicit --schema flag
      logs.length = 0;
      const explicitCode = await runCli([
        'inspect',
        '--schema',
        './src/db/schema/index.ts',
        '--json',
        '--cwd',
        tmpDir,
      ]);
      expect(explicitCode).toBe(0);
      const explicitReport = JSON.parse(logs[0] ?? '{}') as { totalColumns: number };
      expect(explicitReport.totalColumns).toBe(3);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([undefined, 'module', 'commonjs'])(
    'loads TypeScript enums and tsconfig.json path aliases under native Node, with package type %s',
    async (type) => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'thulir-cli-enum-alias-'));

      try {
        const sqliteCore = path.resolve(
          import.meta.dirname,
          '../../drizzle/node_modules/drizzle-orm/sqlite-core/index.js',
        );
        const cliEntry = path.resolve(import.meta.dirname, './index.ts');
        if (type) await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ type }));
        await mkdir(path.join(tmpDir, 'lib/db'), { recursive: true });
        await writeFile(
          path.join(tmpDir, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              baseUrl: '.',
              paths: {
                '@/*': ['./*'],
              },
            },
          }),
        );
        await writeFile(
          path.join(tmpDir, 'lib/db/enums.ts'),
          `
        export enum ActivityKind {
          SIGN_IN = 'SIGN_IN',
          SIGN_OUT = 'SIGN_OUT',
        }
        `,
        );
        await writeFile(
          path.join(tmpDir, 'lib/db/schema.ts'),
          `
        import { sqliteTable, text } from ${JSON.stringify(sqliteCore)};
        import { ActivityKind } from '@/lib/db/enums';

        export const logs = sqliteTable('activity_logs', {
          id: text('id').primaryKey(),
          action: text('action').notNull().default(ActivityKind.SIGN_IN),
          timestamp: text('timestamp').notNull(),
        });

        export enum InlineStatus {
          OPEN = 'OPEN',
          CLOSED = 'CLOSED',
        }
        `,
        );
        await writeFile(
          path.join(tmpDir, 'drizzle.config.ts'),
          `export default { schema: './lib/db/schema.ts', dialect: 'sqlite' };\n`,
        );

        const { stdout } = await execFileAsync(process.execPath, [
          '--input-type=module',
          '-e',
          `import { runCli } from ${JSON.stringify(cliEntry)}; process.exit(await runCli(['inspect', '--json', '--cwd', ${JSON.stringify(tmpDir)}]));`,
        ]);
        const report = JSON.parse(stdout) as {
          totalColumns: number;
          highConfidenceCount: number;
          lowConfidenceCount: number;
        };
        expect(report.totalColumns).toBe(3);
        expect(report.highConfidenceCount).toBe(3);
        expect(report.lowConfidenceCount).toBe(0);
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
