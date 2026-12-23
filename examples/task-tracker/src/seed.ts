import { createThulir, defineFactory } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

const taskFactory = defineFactory(schema.tasks, {
  matchBy: schema.tasks.title,
});

const commentFactory = defineFactory(schema.comments, {
  matchBy: [schema.comments.taskId, schema.comments.body],
});

export const thulir = createThulir({ schema, factories: [taskFactory, commentFactory] });

export const app = thulir.defineScenario('app', { seed: 'v1' }, (plan) => {
  plan.addMany(schema.users, 5);
  plan.addMany(taskFactory, 12);
  plan.addMany(commentFactory, 20);
});

export { db };
