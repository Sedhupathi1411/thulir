import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import * as schema from '../src/db/schema.ts';
import { runScenario } from '../src/seed/index.ts';
import { localDevScenario, stagingScenario } from '../src/seed/scenario.ts';

const envName = process.argv[2]; // undefined targets local D1
if (envName !== undefined && envName !== 'staging') {
  throw new Error(`Unknown environment "${envName}". Use "staging", or nothing for local D1.`);
}
const isStaging = envName === 'staging';

const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  configPath: './wrangler.jsonc',
  environment: envName,
  persist: true,
});

try {
  const db = drizzle(env.DB, { schema });
  const result = await runScenario(db, isStaging ? stagingScenario : localDevScenario, {
    // Staging is shared, so only add what is missing there
    mode: isStaging ? 'skipExisting' : 'reset',
    // D1 does not reveal which database it is, so `reset` needs you to say it
    target: envName ?? 'local',
  });
  console.log(`Seeded ${envName ?? 'local'} D1 (${result.summary.totalRows} rows).`);
} finally {
  await dispose();
}
