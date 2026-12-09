// Type-checked showcase of how Hono + Drizzle tests will use Thulir once implemented.
// (Skipped at runtime while core/drizzle are stubbed.)
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { db } from './db/index.ts';
import { organizations } from './db/schema.ts';
import { taskFactory } from './seed/factories/tasks.ts';
import { userFactory } from './seed/factories/users.ts';
import { withTestPlan } from './seed/index.ts';

describe.skip('Hono + Drizzle API with Thulir (stubbed showcase)', () => {
  it('blocks suspended users from creating tasks', () =>
    withTestPlan(db, { seed: 'blocks-suspended' }, async (tx, plan) => {
      // Auto-synthesizes parent organization on push() and rolls back after assertions
      const suspendedUser = plan.add(userFactory.traits.suspended);
      const seeded = await plan.push();

      const app = createApp(tx);
      const res = await app.request(`/users/${seeded.get(suspendedUser).id}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'task-1', title: 'Should be blocked' }),
      });

      expect(res.status).toBe(403);
    }));

  it('lists only tasks belonging to the requested organization', () =>
    withTestPlan(db, { seed: 'org-task-isolation' }, async (tx, plan) => {
      const targetOrg = plan.add(organizations, { slug: 'target-org' });
      const targetUser = plan.add(userFactory, { orgId: targetOrg });
      const targetTasks = plan.addMany(taskFactory.traits.done, 3, {
        orgId: targetOrg,
        assigneeId: targetUser,
      });

      const otherOrg = plan.add(organizations, { slug: 'other-org' });
      const otherUser = plan.add(userFactory, { orgId: otherOrg });
      plan.addMany(taskFactory, 2, { orgId: otherOrg, assigneeId: otherUser });

      const seeded = await plan.push();

      const org = seeded.get(targetOrg);
      const expectedTasks = seeded.get(targetTasks);

      const app = createApp(tx);
      const res = await app.request(`/orgs/${org.id}/tasks`);
      const body = (await res.json()) as { tasks: typeof expectedTasks };

      expect(res.status).toBe(200);
      expect(body.tasks).toHaveLength(expectedTasks.length);
    }));
});
