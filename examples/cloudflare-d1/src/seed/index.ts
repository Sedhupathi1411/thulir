import { createThulir } from 'thulir/drizzle';
import * as schema from '../db/schema.ts';
import { taskFactory, userFactory } from './factories.ts';

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  matchers: [{ match: 'createdAt', generate: ({ faker }) => faker.date.past({ years: 1 }) }],
  // Explicit factory array stays 100% compatible with Cloudflare workerd bundles (zero node:fs)
  factories: [userFactory, taskFactory],
  dbLimits: {
    // Cloudflare D1 allows at most 100 bound SQL parameters per statement
    maxParams: 100,
  },
});

export const { defineScenario, createPlan, runScenario, inspect } = thulir;
