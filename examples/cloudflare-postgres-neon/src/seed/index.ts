import { createThulir, defineFactory } from 'thulir/drizzle';
import * as schema from '../db/schema.ts';

export const projectFactory = defineFactory(schema.projects, {
  matchBy: schema.projects.slug,
  columns: {
    status: 'active',
    metadata: ({ faker }) => ({
      tier: faker.helpers.arrayElement(['starter', 'growth', 'scale']),
      region: faker.helpers.arrayElement(['us-east', 'eu-west', 'ap-south']),
    }),
  },
  traits: {
    archived: { status: 'archived' },
  },
});

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [projectFactory],
});

export const localDevScenario = thulir.defineScenario('local-dev', { seed: 'neon-v1' }, (plan) => {
  const acme = plan.add(schema.workspaces, { slug: 'acme', name: 'Acme Studio' });
  plan.add(projectFactory, { workspaceId: acme, slug: 'core-api', name: 'Core API' });
  plan.addMany(projectFactory, 2, { workspaceId: acme });

  plan.group('generated-workspaces', () => {
    const ws = plan.addMany(schema.workspaces, 2);
    plan.forEach(ws, () => {
      plan.addMany(projectFactory, 3);
    });
  });
});

export const { defineScenario, createPlan, runScenario, withTestPlan, inspect } = thulir;
