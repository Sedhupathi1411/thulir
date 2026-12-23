import { createThulir, defineFactory } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

const postFactory = defineFactory(schema.posts, {
  columns: {
    readingMinutes: ({ faker }) => faker.number.int({ min: 2, max: 12 }),
  },
});

export const thulir = createThulir({ schema, factories: [postFactory] });

export const dev = thulir.defineScenario('dev', { seed: 'v1' }, (plan) => {
  const authors = plan.addMany(schema.authors, 3);
  plan.addMany(schema.posts, 12, { authorId: plan.pickFrom(authors) });
  plan.addMany(schema.comments, 40);

  const maya = plan.add(schema.authors, { name: 'Maya Rao', email: 'maya@blog.test' });
  plan.add(schema.posts, {
    authorId: maya,
    title: 'Hello, world',
    slug: 'hello-world',
    status: 'published',
  });
});

export { db };
