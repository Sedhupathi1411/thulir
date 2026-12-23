import { drizzle } from 'drizzle-orm/pglite';
import * as schema from './schema';

export const db = drizzle({
  connection: process.env.DATABASE_URL ?? './pgdata',
  schema,
});
