import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { createNeonHttpDb } from './db/index.ts';
import * as schema from './db/schema.ts';
import { localDevScenario, runScenario } from './seed/index.ts';

export interface Env {
  DATABASE_URL: string;
  NEON_LOCAL_PROXY?: string;
}

const app = new Hono<{ Bindings: Env }>();

app.get('/workspaces', async (c) => {
  const db = createNeonHttpDb(c.env.DATABASE_URL, c.env.NEON_LOCAL_PROXY === 'true');
  const rows = await db.select().from(schema.workspaces);
  return c.json({ workspaces: rows });
});

app.get('/workspaces/:id/projects', async (c) => {
  const db = createNeonHttpDb(c.env.DATABASE_URL, c.env.NEON_LOCAL_PROXY === 'true');
  const rows = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.workspaceId, c.req.param('id')));
  return c.json({ projects: rows });
});

app.post('/admin/seed', async (c) => {
  const db = createNeonHttpDb(c.env.DATABASE_URL, c.env.NEON_LOCAL_PROXY === 'true');
  const mode = c.req.query('mode') === 'skipExisting' ? 'skipExisting' : 'reset';
  const result = await runScenario(db, localDevScenario, { mode });
  return c.json({ summary: result.summary });
});

export default app;
