import { defineFactory } from 'thulir/drizzle';
import { organizations, users } from '../../db/schema.ts';

// firstName, lastName, and email are inferred coherently out of the box —
// this factory only defines custom cross-table rules and reusable traits.
export const userFactory = defineFactory(users, {
  matchBy: users.email,
  columns: {
    role: 'member',
    status: 'active',
    createdAt: ({ related, faker, now }) =>
      faker.date.between({ from: related(organizations).createdAt, to: now }),
  },
  traits: {
    admin: { role: 'admin' },
    suspended: { status: 'suspended' },
  },
});
