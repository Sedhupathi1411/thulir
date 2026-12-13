import { createThulir, defineFactory } from 'thulir/drizzle';
import * as schema from '../db/schema.ts';

export const userFactory = defineFactory(schema.users, {
  matchBy: schema.users.email,
  columns: {
    status: 'active',
  },
  traits: {
    suspended: { status: 'suspended' },
  },
});

export const orderFactory = defineFactory(schema.orders, {
  columns: {
    totalCents: ({ faker }) => faker.number.int({ min: 1_000, max: 50_000 }),
  },
  traits: {
    paid: { status: 'paid' },
    delivered: { status: 'delivered' },
  },
});

export const thulir = createThulir({
  schema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [userFactory, orderFactory],
  dbLimits: { batchSize: 500 },
});

export const { defineScenario, createPlan, runScenario, withTestPlan, inspect } = thulir;
