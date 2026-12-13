import { defineFactory } from 'thulir/drizzle';
import { organizations, tasks, users } from '../db/schema.ts';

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

export const taskFactory = defineFactory(tasks, {
  columns: {
    title: ({ faker }) => faker.hacker.phrase(),
    status: ({ faker }) =>
      faker.helpers.weightedArrayElement([
        { weight: 5, value: 'todo' as const },
        { weight: 3, value: 'in_progress' as const },
        { weight: 2, value: 'done' as const },
      ]),
    completedAt: ({ row, faker }) =>
      row.status === 'done' ? faker.date.recent({ days: 14 }) : null,
  },
  traits: {
    done: { status: 'done' },
  },
});
