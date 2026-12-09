import { drizzle } from 'drizzle-orm/sqlite-proxy';
import * as schema from './schema.ts';

// Minimal proxy DB instance for the showcase (swap for D1, LibSQL, or better-sqlite3 in a real app)
export const db = drizzle(async () => ({ rows: [] }), { schema });

export type AppDb = typeof db;
