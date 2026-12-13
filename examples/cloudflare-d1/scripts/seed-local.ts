import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../src/db/schema.ts';
import { runScenario } from '../src/seed/index.ts';
import { localDevScenario } from '../src/seed/scenario.ts';

const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  configPath: './wrangler.jsonc',
  persist: true,
});

try {
  const db = drizzle(env.DB, { schema });
  const result = await runScenario(db, localDevScenario, { mode: 'reset' });
  console.log(
    `Seeded D1 (${result.summary.totalRows} rows across ${result.summary.tables.length} tables).`,
  );
} finally {
  await dispose();
}
