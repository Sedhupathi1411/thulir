import { defineFactory } from 'thulir/drizzle';
import { tasks } from '../../db/schema.ts';

export const taskFactory = defineFactory(tasks, {
  columns: {
    title: ({ faker }) => faker.hacker.phrase(),
    status: ({ faker }) =>
      faker.helpers.weightedArrayElement([
        { weight: 5, value: 'todo' as const },
        { weight: 3, value: 'in_progress' as const },
        { weight: 2, value: 'done' as const },
      ]),
    // Reacts automatically to `row.status` — including when traits or overrides set `status: 'done'`
    completedAt: ({ row, faker }) =>
      row.status === 'done' ? faker.date.recent({ days: 14 }) : null,
  },
  traits: {
    done: {
      status: 'done',
    },
  },
});
