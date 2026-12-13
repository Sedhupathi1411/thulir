import { organizations, plans } from '../db/schema.ts';
import { defineScenario, orderFactory, userFactory } from './index.ts';

export const appScenario = defineScenario(
  'app',
  { seed: 'pg-hyperdrive-v1' },
  (plan, params: { orgs?: number; usersPerOrg?: number } = {}) => {
    const orgCount = params.orgs ?? 3;
    const usersPerOrg = params.usersPerOrg ?? 4;

    const pro = plan.upsert(
      plans,
      {
        slug: 'pro',
        name: 'Pro',
        monthlyPrice: '29.00',
        features: { seats: 10, sso: false },
      },
      { on: plans.slug },
    );
    const enterprise = plan.upsert(
      plans,
      {
        slug: 'enterprise',
        name: 'Enterprise',
        monthlyPrice: '199.00',
        features: { seats: 100, sso: true },
      },
      { on: plans.slug },
    );

    const acme = plan.add(organizations, {
      slug: 'acme',
      name: 'Acme Corp',
      planId: enterprise,
    });
    const admin = plan.add(userFactory, { orgId: acme, email: 'admin@acme.com' });
    plan.addMany(orderFactory.traits.paid, 2, { userId: admin });

    plan.group('generated-orgs', () => {
      const orgs = plan.addMany(organizations, orgCount, { planId: pro });
      plan.forEach(orgs, () => {
        const members = plan.addMany(userFactory, usersPerOrg);
        plan.forEach(members, () => {
          plan.addMany(orderFactory, { min: 1, max: 3 });
        });
      });
    });
  },
);

export const localDevScenario = appScenario.with(
  { orgs: 3, usersPerOrg: 3 },
  { name: 'local-dev' },
);

export const stagingScenario = appScenario.with({ orgs: 10, usersPerOrg: 8 }, { name: 'staging' });
