import type { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';

/** Drizzle over `node:sqlite`, working with the sqlite-proxy client of both Drizzle 0.x and 1.x. */
export function drizzleNodeSqlite<TSchema extends Record<string, unknown>>(
  sqlite: DatabaseSync,
  schema: TSchema,
  onStatement?: (sql: string) => void,
) {
  const execute = (sql: string, params: unknown[], method: string, rowMode: string) => {
    onStatement?.(sql);
    const statement = sqlite.prepare(sql);
    const bound = params as (string | number | Uint8Array | null)[];
    if (method === 'run') {
      statement.run(...bound);
      return [];
    }
    statement.setReturnArrays(rowMode === 'array');
    const rows = method === 'get' ? statement.get(...bound) : statement.all(...bound);
    return (rows ?? []) as unknown[];
  };

  // 0.x calls the function itself; 1.x calls the methods
  const client = Object.assign(
    async (sql: string, params: unknown[], method: string) => ({
      rows: execute(sql, params, method, 'array'),
    }),
    {
      all: async (sql: string, params: unknown[], rowMode: string) =>
        execute(sql, params, 'all', rowMode),
      get: async (sql: string, params: unknown[], rowMode: string) =>
        execute(sql, params, 'get', rowMode),
      run: async (sql: string, params: unknown[]) => execute(sql, params, 'run', 'array'),
    },
  );
  return drizzle(client, { schema });
}
