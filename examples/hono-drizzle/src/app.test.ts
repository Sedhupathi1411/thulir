import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createInMemoryDb, db } from './db/index.ts';
import { organizations } from './db/schema.ts';
import { taskFactory } from './seed/factories/tasks.ts';
import { userFactory } from './seed/factories/users.ts';
import { runScenario, withTestPlan } from './seed/index.ts';
import { localDevScenario } from './seed/scenarios/local-dev.ts';

describe('Hono + Drizzle API with Thulir (live node:sqlite)', () => {
  it('blocks suspended users from creating tasks', () =>
    withTestPlan(db, { seed: 'blocks-suspended' }, async (tx, plan) => {
      // Auto-synthesizes parent organization + country on push() and rolls back after assertions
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

  it('seeds the full local-dev scenario with correlated org-geo dataset and serves it via Hono', async () => {
    const scenarioDb = createInMemoryDb();
    const seeded = await runScenario(scenarioDb, localDevScenario, { mode: 'reset' });

    expect(seeded.summary.totalRows).toBeGreaterThan(20);

    const app = createApp(scenarioDb);
    const res = await app.request('/orgs');
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      organizations: { slug: string; countryCode: string; city: string; timezone: string }[];
    };
    expect(body.organizations).toHaveLength(3); // acme + 2 generated orgs

    const acme = body.organizations.find((o) => o.slug === 'acme');
    expect(acme?.countryCode).toBe('US');
    expect(acme?.timezone).toMatch(/^America\//);
  });
});
