import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import * as d1Schema from './db/d1-schema.ts';
import { d1Scenario, d1Thulir } from './seed/d1.ts';
import { type Env, WorkspaceDO } from './workspace-do.ts';

export { WorkspaceDO };

const app = new Hono<{ Bindings: Env }>();

app.get('/orgs', async (c) => {
  const db = drizzle(c.env.DB, { schema: d1Schema });
  const rows = await db.select().from(d1Schema.organizations);
  return c.json({ organizations: rows });
});

app.get('/orgs/:slug/boards', async (c) => {
  const slug = c.req.param('slug');
  const stub = c.env.WORKSPACE_DO.getByName(slug);
  const boards = await stub.listBoards();
  return c.json({ orgSlug: slug, boards });
});

app.post('/admin/seed', async (c) => {
  // The route clears data and has no login, so it stays off unless this environment opts in
  const target = c.env.SEED_TARGET;
  if (!target) return c.notFound();
  const db = drizzle(c.env.DB, { schema: d1Schema });
  const d1Result = await d1Thulir.runScenario(db, d1Scenario, { mode: 'reset', target });
  const orgs = await db.select().from(d1Schema.organizations);

  const doSummaries: Record<string, unknown> = {};
  for (const org of orgs) {
    const stub = c.env.WORKSPACE_DO.getByName(org.slug);
    doSummaries[org.slug] = await stub.seedWorkspace(org.slug, 'reset');
  }

  return c.json({ d1: d1Result.summary, durableObjects: doSummaries });
});

export default app;
