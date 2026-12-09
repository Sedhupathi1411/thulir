import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDb } from './db/index.ts';
import { organizations, tasks, users } from './db/schema.ts';

export function createApp(db: AppDb) {
  const app = new Hono();

  app.get('/orgs', async (c) => {
    const rows = await db.select().from(organizations);
    return c.json({ organizations: rows });
  });

  app.get('/orgs/:id/tasks', async (c) => {
    const orgId = c.req.param('id');
    const rows = await db.select().from(tasks).where(eq(tasks.orgId, orgId));
    return c.json({ tasks: rows });
  });

  app.post('/users/:id/tasks', async (c) => {
    const userId = c.req.param('id');
    const [user] = await db.select().from(users).where(eq(users.id, userId));

    if (!user) {
      return c.json({ error: 'User not found' }, 404);
    }
    if (user.status === 'suspended') {
      return c.json({ error: 'Suspended users cannot create tasks' }, 403);
    }

    const body = await c.req.json<{ id: string; title: string }>();
    const [created] = await db
      .insert(tasks)
      .values({
        id: body.id,
        orgId: user.orgId,
        assigneeId: user.id,
        title: body.title,
        status: 'todo',
      })
      .returning();

    return c.json({ task: created }, 201);
  });

  return app;
}
