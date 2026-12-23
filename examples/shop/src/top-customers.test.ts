import { expect, it } from 'vitest';
import * as schema from './db/schema';
import { db, thulir } from './seed';
import { topCustomers } from './top-customers';

it('ignores cancelled orders', () =>
  thulir.withTestPlan(db, async (tx, plan) => {
    const customer = plan.add(schema.customers, { name: 'Test Shopper' });
    plan.add(schema.orders, { customerId: customer, status: 'paid', totalCents: 9_000_000 });
    plan.add(schema.orders, { customerId: customer, status: 'cancelled', totalCents: 5_000_000 });
    await plan.push();

    const [first] = await topCustomers(tx);
    expect(first).toEqual({ name: 'Test Shopper', spentCents: 9_000_000 });
  }));
