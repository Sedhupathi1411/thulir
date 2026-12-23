import { desc, eq, ne, sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './db/schema';

/** Customers who spent the most. Cancelled orders do not count. */
export function topCustomers(db: PgDatabase<PgQueryResultHKT, typeof schema>, limit = 5) {
  const spentCents = sql<number>`sum(${schema.orders.totalCents})::int`;
  return db
    .select({ name: schema.customers.name, spentCents })
    .from(schema.orders)
    .innerJoin(schema.customers, eq(schema.customers.id, schema.orders.customerId))
    .where(ne(schema.orders.status, 'cancelled'))
    .groupBy(schema.customers.id)
    .orderBy(desc(spentCents))
    .limit(limit);
}
