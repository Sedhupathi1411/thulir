import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import * as schema from './db/schema.ts';
import { runScenario } from './seed/index.ts';
import { localDevScenario } from './seed/scenario.ts';

export interface Env {
  DB: D1Database;
  /** Set only where seeding is allowed, e.g. `wrangler dev --var SEED_TARGET:local`. */
  SEED_TARGET?: string;
}

const app = new Hono<{ Bindings: Env }>();

app.get('/orgs', async (c) => {
  const db = drizzle(c.env.DB, { schema });
  const rows = await db.select().from(schema.organizations);
  return c.json({ organizations: rows });
});

app.get('/orgs/:id/tasks', async (c) => {
  const db = drizzle(c.env.DB, { schema });
  const rows = await db
    .select()
    .from(schema.tasks)
    .where(eq(schema.tasks.orgId, c.req.param('id')));
  return c.json({ tasks: rows });
});

// Optional local/preview endpoint demonstrating in-Worker seeding directly inside workerd
app.post('/admin/seed', async (c) => {
  // The route clears data and has no login, so it stays off unless this environment opts in
  const target = c.env.SEED_TARGET;
  if (!target) return c.notFound();
  const db = drizzle(c.env.DB, { schema });
  const mode = c.req.query('mode') === 'reset' ? 'reset' : 'skipExisting';
  const result = await runScenario(db, localDevScenario, { mode, target });
  return c.json({ summary: result.summary });
});

export default app;
