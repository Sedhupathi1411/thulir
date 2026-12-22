import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { integer, pgTable, primaryKey, serial, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { expect, it } from 'vitest';
import { createThulir } from '../src/index.ts';

const authors = pgTable('authors', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
});
const posts = pgTable('posts', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  authorId: integer('author_id')
    .notNull()
    .references(() => authors.id),
});
const likes = pgTable(
  'likes',
  {
    postId: integer('post_id')
      .notNull()
      .references(() => posts.id),
    authorId: integer('author_id')
      .notNull()
      .references(() => authors.id),
  },
  (t) => [primaryKey({ columns: [t.postId, t.authorId] })],
);

it('adding a parent moves few existing pickFrom and connect links, and only to that parent', async () => {
  const client = new PGlite();
  await client.exec(`
    CREATE TABLE authors (id SERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE);
    CREATE TABLE posts (id SERIAL PRIMARY KEY, slug TEXT NOT NULL UNIQUE, author_id INT NOT NULL REFERENCES authors);
    CREATE TABLE likes (post_id INT REFERENCES posts, author_id INT REFERENCES authors, PRIMARY KEY (post_id, author_id));
  `);
  const db = drizzle({ client });
  const thulir = createThulir({ schema: { authors, posts, likes } });

  const seedWith = async (authorCount: number) => {
    const scenario = thulir.defineScenario('links', (plan) => {
      const a = plan.addMany(authors, authorCount);
      const p = plan.addMany(posts, 200, { authorId: plan.pickFrom(a) });
      plan.connect(likes, p, a, { perLeft: 2 });
    });
    await thulir.runScenario(db, scenario, { mode: 'reset' });
    const postRows = await db
      .select({ slug: posts.slug, email: authors.email })
      .from(posts)
      .innerJoin(authors, eq(authors.id, posts.authorId));
    const likeRows = await db
      .select({ slug: posts.slug, email: authors.email })
      .from(likes)
      .innerJoin(posts, eq(posts.id, likes.postId))
      .innerJoin(authors, eq(authors.id, likes.authorId));
    return {
      emails: new Set((await db.select().from(authors)).map((r) => r.email)),
      posts: new Set(postRows.map((r) => `${r.slug} ${r.email}`)),
      likes: new Set(likeRows.map((r) => `${r.slug} ${r.email}`)),
    };
  };

  const before = await seedWith(10);
  const after = await seedWith(11);
  const [added] = [...after.emails].filter((email) => !before.emails.has(email));
  for (const kind of ['posts', 'likes'] as const) {
    const changed = [...after[kind]].filter((link) => !before[kind].has(link));
    expect(changed.every((link) => link.endsWith(` ${added}`))).toBe(true);
    // Ideal share is 1 in 11
    expect(changed.length / after[kind].size).toBeLessThan(0.18);
    expect(changed.length).toBeGreaterThan(0);
  }
  await client.close();
});
