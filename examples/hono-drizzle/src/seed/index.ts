import { createThulir } from 'thulir/drizzle';
import * as schema from '../db/schema.ts';
import { orgGeoDataset } from './datasets/geo.ts';

export const thulir = createThulir({
  schema,
  // Fixed UTC reference date keeps `faker.date.*` and `now` deterministic across runs & machines
  referenceDate: '2025-01-01T00:00:00.000Z',
  // User-defined correlated datasets keep sibling columns (countryCode, city, timezone) real & aligned
  datasets: [orgGeoDataset],
  // Narrow project-wide matchers so nullable lifecycle timestamps (`completedAt`, `deletedAt`) stay safe
  matchers: [{ match: 'createdAt', generate: ({ faker }) => faker.date.past({ years: 1 }) }],
  // Optional: only needed for tables with custom business logic or traits
  factories: './factories',
  // `db` is an in-memory database behind sqlite-proxy, which cannot report its address
  targets: { resettable: ['sqlite-proxy'] },
  dbLimits: {
    // Example: configure for Cloudflare D1's 100-parameter statement limit
    maxParams: 100,
  },
});

export const { defineScenario, createPlan, runScenario, withTestPlan, inspect } = thulir;
