import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { createPgDb } from './db/index.ts';
import * as schema from './db/schema.ts';
import { runScenario } from './seed/index.ts';
import { localDevScenario } from './seed/scenario.ts';

export interface Env {
  HYPERDRIVE: Hyperdrive;
}

const app = new Hono<{ Bindings: Env }>();

app.get('/orgs', async (c) => {
  const { db, close } = createPgDb(c.env.HYPERDRIVE.connectionString);
  try {
    const rows = await db.select().from(schema.organizations);
    return c.json({ organizations: rows });
  } finally {
    c.executionCtx.waitUntil(close());
  }
});

app.get('/orgs/:id/users', async (c) => {
  const { db, close } = createPgDb(c.env.HYPERDRIVE.connectionString);
  try {
    const rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.orgId, c.req.param('id')));
    return c.json({ users: rows });
  } finally {
    c.executionCtx.waitUntil(close());
  }
});

app.post('/admin/seed', async (c) => {
  const { db, close } = createPgDb(c.env.HYPERDRIVE.connectionString);
  try {
    const mode = c.req.query('mode') === 'skipExisting' ? 'skipExisting' : 'reset';
    const result = await runScenario(db, localDevScenario, { mode });
    return c.json({ summary: result.summary });
  } finally {
    c.executionCtx.waitUntil(close());
  }
});

export default app;
