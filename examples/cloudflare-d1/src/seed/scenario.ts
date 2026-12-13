import type { CountSpec } from 'thulir';
import { organizations, plans } from '../db/schema.ts';
import { taskFactory, userFactory } from './factories.ts';
import { defineScenario } from './index.ts';

export interface D1ScaleParams {
  readonly orgs?: number;
  readonly usersPerOrg?: CountSpec;
  readonly tasksPerUser?: CountSpec;
}

export const appScenario = defineScenario(
  'app',
  { seed: 'd1-v1' },
  (plan, params: D1ScaleParams = {}) => {
    const orgCount = params.orgs ?? 3;
    const usersPerOrg = params.usersPerOrg ?? { min: 2, max: 5 };
    const tasksPerUser = params.tasksPerUser ?? { min: 1, max: 3 };

    const pro = plan.upsert(
      plans,
      { slug: 'pro', name: 'Pro', priceCents: 2_900 },
      { on: plans.slug },
    );
    const enterprise = plan.upsert(
      plans,
      { slug: 'enterprise', name: 'Enterprise', priceCents: 9_900 },
      { on: plans.slug },
    );

    const acme = plan.add(organizations, {
      slug: 'acme',
      name: 'Acme Corp',
      planId: enterprise,
    });
    const admin = plan.add(userFactory.traits.admin, {
      orgId: acme,
      email: 'admin@acme.com',
    });
    plan.addMany(taskFactory, 3, { orgId: acme, assigneeId: admin });

    plan.group('generated-orgs', () => {
      const orgs = plan.addMany(organizations, orgCount, { planId: pro });
      plan.forEach(orgs, () => {
        const members = plan.addMany(userFactory, usersPerOrg);
        plan.forEach(members, () => {
          plan.addMany(taskFactory, tasksPerUser);
        });
      });
    });
  },
);

export const localDevScenario = appScenario.with(
  { orgs: 3, usersPerOrg: 4, tasksPerUser: 2 },
  { name: 'local-dev' },
);

export const stagingScenario = appScenario.with(
  { orgs: 6, usersPerOrg: { min: 3, max: 6 }, tasksPerUser: { min: 1, max: 4 } },
  { name: 'staging' },
);
