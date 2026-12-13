import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.ts';

export function createPgDb(connectionString: string) {
  // `prepare: false` is recommended when connecting through Cloudflare Hyperdrive / PgBouncer
  const sql = postgres(connectionString, { prepare: false, max: 5 });
  const db = drizzle(sql, { schema });
  return {
    db,
    close: () => sql.end({ timeout: 5 }),
  };
}

// Lazy CLI-compatible default export when DATABASE_URL is present in Node
const defaultUrl = typeof process !== 'undefined' ? process.env.DATABASE_URL : undefined;
export const db = defaultUrl ? createPgDb(defaultUrl).db : undefined;
