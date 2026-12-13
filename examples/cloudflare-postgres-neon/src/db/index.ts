import { neon, neonConfig, Pool } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNeonPool } from 'drizzle-orm/neon-serverless';
import * as schema from './schema.ts';

export function configureNeonLocalProxy(enabled: boolean): void {
  if (!enabled) return;
  neonConfig.fetchEndpoint = (host) => `http://${host}:5433/sql`;
  neonConfig.wsProxy = (host) => `${host}:5433/v2`;
  neonConfig.useSecureWebSocket = false;
  neonConfig.pipelineTLS = false;
  neonConfig.pipelineConnect = false;
}

/**
 * Stateless HTTP driver for Cloudflare Workers (zero persistent sockets).
 * Thulir's adapter detects `NeonHttpSession` and runs batches sequentially without `BEGIN`.
 */
export function createNeonHttpDb(connectionString: string, useLocalProxy = false) {
  configureNeonLocalProxy(useLocalProxy);
  const client = neon(connectionString);
  return drizzleNeonHttp({ client, schema });
}

/**
 * WebSocket Pool driver supporting interactive transactions and `withTestPlan` rollbacks.
 */
export function createNeonPoolDb(connectionString: string, useLocalProxy = false) {
  configureNeonLocalProxy(useLocalProxy);
  const pool = new Pool({ connectionString });
  const db = drizzleNeonPool({ client: pool, schema });
  return {
    db,
    close: () => pool.end(),
  };
}
