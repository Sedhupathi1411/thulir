// Writes the data shown in docs/tutorials, by running the code of each step.
//   pnpm build && pnpm docs:previews           write the previews
//   pnpm build && pnpm docs:previews --check   fail if one is out of date
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const output = path.join(root, 'docs/tutorials/previews');
const check = process.argv.includes('--check');

/** A copy of an example, inside it so that its dependencies are found */
async function project(name) {
  const example = path.join(root, 'examples', name);
  const cwd = await mkdtemp(path.join(example, '.preview-'));
  await cp(path.join(example, 'drizzle.config.ts'), path.join(cwd, 'drizzle.config.ts'));
  await cp(path.join(example, 'src'), path.join(cwd, 'src'), { recursive: true });
  await writeFile(path.join(cwd, 'package.json'), '{ "type": "module" }');

  const exec = async (args, databaseUrl) => {
    const env = { ...process.env };
    delete env.DATABASE_URL;
    if (databaseUrl) env.DATABASE_URL = databaseUrl;
    return (await run(process.execPath, args, { cwd, env })).stdout;
  };
  return {
    write: (file, code) => writeFile(path.join(cwd, file), code),
    example: (file) => readFile(path.join(example, file), 'utf8'),
    async seed(scenario, mode, databaseUrl) {
      await exec([path.join(example, 'node_modules/drizzle-kit/bin.cjs'), 'push'], databaseUrl);
      const cli = path.join(root, 'packages/thulir/dist/cli.mjs');
      await exec([cli, 'run', scenario, '--mode', mode], databaseUrl);
    },
    script: (code) => exec(['--input-type=module', '-e', code]),
    remove: () => rm(cwd, { recursive: true, force: true }),
  };
}

/** The code blocks of a tutorial that start with `// <file>` */
async function tutorialCode(name) {
  const text = await readFile(path.join(root, 'docs/tutorials', `${name}.md`), 'utf8');
  const blocks = [...text.matchAll(/```ts\n(.*?)```/gs)].map((match) => match[1]);
  const find = (start) => {
    const block = blocks.find((code) => code.startsWith(start));
    if (!block) throw new Error(`${name}.md has no code block starting with "${start}"`);
    return block;
  };
  return { find };
}

function insertAfter(code, line, added) {
  if (!code.includes(line)) throw new Error(`Cannot find ${JSON.stringify(line)}`);
  return code.replace(line, line + added);
}

async function sqlite(app, file, queries) {
  const result = await app.script(`
    import { createClient } from '@libsql/client';
    const client = createClient({ url: 'file:${file}' });
    const tables = {};
    for (const [name, sql] of Object.entries(${JSON.stringify(queries)})) {
      tables[name] = (await client.execute(sql)).rows.map((row) => ({ ...row }));
    }
    console.log(JSON.stringify(tables));`);
  return JSON.parse(result);
}

async function postgres(app, queries) {
  const result = await app.script(`
    import { PGlite } from '@electric-sql/pglite';
    const client = new PGlite('./pgdata');
    const tables = {};
    for (const [name, sql] of Object.entries(${JSON.stringify(queries)})) {
      tables[name] = (await client.query(sql)).rows;
    }
    await client.close();
    console.log(JSON.stringify(tables));`);
  return JSON.parse(result);
}

const MAX_ROWS = 13;

/** `isMarked(row, column, table)` decides which cells are highlighted */
function preview(tables, isMarked = () => false) {
  return Object.entries(tables).map(([name, rows]) => ({
    name,
    total: rows.length,
    columns: Object.keys(rows[0]),
    rows: rows
      .slice(0, MAX_ROWS)
      .map((row) =>
        Object.entries(row).map(([column, value]) =>
          isMarked(row, column, name) ? { value, marked: true } : { value },
        ),
      ),
  }));
}

/** Highlights what differs from an earlier step */
const changedSince = (before) => (row, column, table) => {
  const old = before[table]?.find((candidate) => candidate.id === row.id);
  return !old || old[column] !== row[column];
};

async function blog() {
  const app = await project('blog');
  try {
    const code = await tutorialCode('blog');
    // Tables are in the order the seed adds them
    const queries = (extra = '') => ({
      authors: 'select id, name, email from authors order by id',
      posts: `select p.id, title, a.name as author, status, date(p.created_at, 'unixepoch') as created_at${extra}
              from posts p join authors a on a.id = author_id order by p.id`,
      comments: `select c.id, p.title as post, author_name, date(c.created_at, 'unixepoch') as created_at
                 from comments c join posts p on p.id = post_id order by c.id`,
    });

    const seed = code.find('// src/seed.ts');
    await app.write('src/db/schema.ts', code.find('// src/db/schema.ts'));
    await app.write('src/seed.ts', seed);
    await app.seed('dev', 'reset');
    const first = await sqlite(app, 'blog.db', queries());

    const line = '  plan.addMany(schema.comments, 40);\n';
    await app.write('src/seed.ts', insertAfter(seed, line, code.find('const maya')));
    await app.seed('dev', 'reset');
    const second = await sqlite(app, 'blog.db', queries());

    const start = seed.indexOf('  plan.addMany(schema.authors');
    const body = code.find('const authors');
    await app.write('src/seed.ts', `${seed.slice(0, start)}${body}});\n\nexport { db };\n`);
    await app.seed('dev', 'reset');
    const third = await sqlite(app, 'blog.db', queries());

    await app.write('src/db/schema.ts', await app.example('src/db/schema.ts'));
    await app.write('src/seed.ts', await app.example('src/seed.ts'));
    await app.seed('dev', 'reset');
    const fourth = await sqlite(app, 'blog.db', queries(', reading_minutes'));

    return {
      'blog-1': preview(first),
      'blog-2': preview(second, changedSince(first)),
      'blog-3': preview(third, changedSince(first)),
      'blog-4': preview(fourth, changedSince(third)),
    };
  } finally {
    await app.remove();
  }
}

async function shop() {
  const app = await project('shop');
  try {
    const code = await tutorialCode('shop');
    const money = (cents) => `to_char(${cents} / 100.0, 'FM999990.00')`;
    const queries = {
      products: `select id, sku, name, category, ${money('price_cents')} as price from products order by id`,
      customers: 'select id, name, email, city from customers order by id',
      orders: `select o.id, c.name as customer, status, ${money('total_cents')} as total,
                 (select ${money('sum(quantity * unit_price_cents)')} from order_items where order_id = o.id)
                   as sum_of_items, to_char(shipped_at, 'YYYY-MM-DD') as shipped_at
               from orders o join customers c on c.id = customer_id order by o.id`,
      order_items: `select i.id, order_id, p.name as product, quantity,
                      ${money('unit_price_cents')} as unit_price, ${money('price_cents')} as product_price
                    from order_items i join products p on p.id = product_id order by i.id`,
    };
    const wrong = (row, column) =>
      (column === 'total' && row.total !== row.sum_of_items) ||
      (column === 'unit_price' && row.unit_price !== row.product_price);

    await app.write('src/seed.ts', code.find('// src/seed.ts'));
    await app.seed('dev', 'reset');
    const first = await postgres(app, queries);

    await app.write('src/seed.ts', await app.example('src/seed.ts'));
    await app.seed('dev', 'reset');
    const second = await postgres(app, queries);

    return { 'shop-1': preview(first, wrong), 'shop-2': preview(second, wrong) };
  } finally {
    await app.remove();
  }
}

async function branchesAndStaging() {
  const app = await project('task-tracker');
  try {
    const code = await tutorialCode('branches-and-staging');
    const staging = 'file:staging.db';
    const queries = (priority = '') => ({
      users: 'select id, name, email from users order by id',
      tasks: `select t.id, title, status, u.name as assignee${priority}
              from tasks t join users u on u.id = assignee_id order by t.id`,
    });
    const comments = {
      comments: `select c.id, t.title as task, u.name as author
                 from comments c join tasks t on t.id = task_id join users u on u.id = author_id order by c.id`,
    };

    await app.write('src/db/schema.ts', code.find('// src/db/schema.ts'));
    await app.write('src/seed.ts', code.find('// src/seed.ts'));
    await app.seed('app', 'skipExisting', staging);
    const first = await sqlite(app, 'staging.db', queries());
    await app.script(`
      import { createClient } from '@libsql/client';
      const client = createClient({ url: 'file:staging.db' });
      await client.execute("update tasks set status = 'done' where id = 1");
      await client.execute("update users set name = 'Priya Nair' where id = 2");`);

    await app.write('src/db/schema.ts', await app.example('src/db/schema.ts'));
    await app.write('src/seed.ts', await app.example('src/seed.ts'));
    await app.seed('app', 'reset');
    await app.seed('app', 'skipExisting', staging);
    const all = { ...queries(', priority'), ...comments };
    const local = await sqlite(app, 'local.db', all);
    const shared = await sqlite(app, 'staging.db', all);

    return {
      'branches-1': preview(first),
      'branches-2': preview(local, changedSince(first)),
      'branches-3': preview(shared, changedSince(local)),
    };
  } finally {
    await app.remove();
  }
}

const previews = Object.assign({}, ...(await Promise.all([blog(), shop(), branchesAndStaging()])));
await mkdir(output, { recursive: true });
const outdated = [];
for (const [name, tables] of Object.entries(previews)) {
  const file = path.join(output, `${name}.json`);
  const json = `${JSON.stringify(tables)}\n`;
  if (!check) await writeFile(file, json);
  else if ((await readFile(file, 'utf8').catch(() => '')) !== json) outdated.push(name);
}
if (outdated.length > 0) {
  console.error(`Out of date: ${outdated.join(', ')}. Run pnpm docs:previews`);
  process.exitCode = 1;
}
