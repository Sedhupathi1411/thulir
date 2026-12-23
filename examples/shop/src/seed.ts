import { createThulir, defineFactory } from 'thulir/drizzle';
import { catalog } from './catalog';
import { db } from './db';
import * as schema from './db/schema';

const orderFactory = defineFactory(schema.orders, {
  columns: {
    status: ({ faker }) =>
      faker.helpers.weightedArrayElement([
        { value: 'shipped', weight: 5 },
        { value: 'paid', weight: 3 },
        { value: 'pending', weight: 1 },
        { value: 'cancelled', weight: 1 },
      ]),
    totalCents: ({ children }) =>
      children(schema.orderItems).reduce(
        (sum, item) => sum + item.quantity * item.unitPriceCents,
        0,
      ),
  },
});

const orderItemFactory = defineFactory(schema.orderItems, {
  columns: {
    quantity: ({ faker }) => faker.number.int({ min: 1, max: 3 }),
    unitPriceCents: ({ related }) => related(schema.products).priceCents,
  },
});

export const thulir = createThulir({ schema, factories: [orderFactory, orderItemFactory] });

export const dev = thulir.defineScenario('dev', { seed: 'v1' }, (plan) => {
  const products = plan.upsertMany(schema.products, catalog, { on: schema.products.sku });
  const customers = plan.addMany(schema.customers, 10);

  const orders = plan.addMany(orderFactory, { min: 1, max: 3 }, { forEach: customers });
  plan.connect(orderItemFactory, orders, products, { perLeft: { min: 1, max: 4 } });
});

export { db };
