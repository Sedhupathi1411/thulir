import { createThulir, defineFactory } from 'thulir/drizzle';
import * as d1Schema from '../db/d1-schema.ts';

export const userFactory = defineFactory(d1Schema.users, {
  matchBy: d1Schema.users.email,
  columns: {
    role: 'member',
  },
  traits: {
    admin: { role: 'admin' },
  },
});

export const d1Thulir = createThulir({
  schema: d1Schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [userFactory],
  dbLimits: { maxParams: 100 },
});

export const d1Scenario = d1Thulir.defineScenario('d1-global', { seed: 'd1-do-v1' }, (plan) => {
  const acme = plan.add(d1Schema.organizations, { slug: 'acme', name: 'Acme Corp' });
  plan.add(userFactory.traits.admin, { orgId: acme, email: 'admin@acme.com' });
  plan.addMany(userFactory, 2, { orgId: acme });

  const beta = plan.add(d1Schema.organizations, { slug: 'beta', name: 'Beta Labs' });
  plan.add(userFactory.traits.admin, { orgId: beta, email: 'admin@beta.dev' });
});
