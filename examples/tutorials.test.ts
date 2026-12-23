import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, it } from 'vitest';

// Runs the commands that docs/tutorials tells readers to run
const run = promisify(execFile);
const examples = path.dirname(fileURLToPath(import.meta.url));
const thulirCli = path.join(examples, '../packages/thulir/dist/cli.mjs');

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'thulir-tutorials-'));
});
afterAll(() => rm(tmp, { recursive: true, force: true }));

function project(name: string, databaseUrl: () => string) {
  const cwd = path.join(examples, name);
  const exec = async (file: string, args: string[]) => {
    const env = { ...process.env, DATABASE_URL: databaseUrl() };
    return (await run(file, args, { cwd, env })).stdout;
  };
  return {
    bin: (command: string, ...args: string[]) =>
      exec(path.join(cwd, 'node_modules/.bin', command), args),
    thulir: (...args: string[]) => exec(process.execPath, [thulirCli, ...args]),
    // Runs in the project, so its own database driver is found
    script: (code: string) => exec(process.execPath, ['--input-type=module', '-e', code]),
  };
}

const libsql = `
  import { createClient } from '@libsql/client';
  const client = createClient({ url: process.env.DATABASE_URL });
`;

// Each test starts several processes, which takes long on a busy machine
describe.concurrent('tutorials', { timeout: 90_000 }, () => {
  it('blog: the same posts after every reset', async ({ expect }) => {
    const blog = project('blog', () => `file:${path.join(tmp, 'blog.db')}`);
    const posts = `${libsql}
      const { rows } = await client.execute('select * from posts order by id');
      console.log(JSON.stringify(rows));`;

    await blog.bin('drizzle-kit', 'push');
    await blog.thulir('run', 'dev', '--mode', 'reset');
    const first = await blog.script(posts);
    await blog.thulir('run', 'dev', '--mode', 'reset');

    expect(JSON.parse(first)).toHaveLength(13);
    expect(await blog.script(posts)).toBe(first);
  });

  it('shop: order totals add up, and its own test passes', async ({ expect }) => {
    const shop = project('shop', () => path.join(tmp, 'pgdata'));

    await shop.bin('drizzle-kit', 'push');
    await shop.thulir('run', 'dev', '--mode', 'reset');
    const wrongTotals = await shop.script(`
      import { PGlite } from '@electric-sql/pglite';
      const client = new PGlite(process.env.DATABASE_URL);
      const { rows } = await client.query(\`
        select count(*)::int as orders, count(*) filter (where total_cents <> (
          select sum(quantity * unit_price_cents) from order_items where order_id = orders.id
        ))::int as wrong from orders\`);
      await client.close();
      console.log(JSON.stringify(rows[0]));`);

    expect(JSON.parse(wrongTotals)).toEqual({ orders: 20, wrong: 0 });
    await shop.bin('vitest', 'run', '--root', '.');
  });

  it('task tracker: skipExisting keeps edits and adds nothing twice', async ({ expect }) => {
    const tracker = project('task-tracker', () => `file:${path.join(tmp, 'staging.db')}`);

    await tracker.bin('drizzle-kit', 'push');
    await tracker.thulir('run', 'app', '--mode', 'skipExisting');
    await tracker.script(`${libsql}
      await client.execute("update tasks set status = 'done' where id = 1");`);
    const second = await tracker.thulir('run', 'app', '--mode', 'skipExisting');
    const status = await tracker.script(`${libsql}
      console.log((await client.execute('select status from tasks where id = 1')).rows[0].status);`);

    expect(second).toContain('0 rows written');
    expect(status.trim()).toBe('done');
  });
});
