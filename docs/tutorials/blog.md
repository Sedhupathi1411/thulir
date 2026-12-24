<script setup>
import first from './previews/blog-1.json';
import withMaya from './previews/blog-2.json';
import withPost from './previews/blog-3.json';
import withReadingTime from './previews/blog-4.json';
</script>

# Seed a Blog

An empty blog is hard to work on: no posts to list, no comments to style. In this tutorial you fill one with authors, posts and comments, then change the seed and see what happens to the data you already had.

It takes about five minutes. The finished code is in [`examples/blog`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/blog).

## 1. Create the project

```bash
mkdir blog && cd blog
npm init -y && npm pkg set type=module
npm install drizzle-orm @libsql/client
npm install -D drizzle-kit thulir@beta
```

The database is a SQLite file, so there is nothing else to install.

## 2. Describe the tables

```ts
// src/db/schema.ts
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const authors = sqliteTable('authors', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  bio: text('bio'),
});

export const posts = sqliteTable('posts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  authorId: integer('author_id')
    .notNull()
    .references(() => authors.id),
  title: text('title').notNull(),
  slug: text('slug').notNull().unique(),
  body: text('body').notNull(),
  status: text('status', { enum: ['draft', 'published'] })
    .notNull()
    .default('draft'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const comments = sqliteTable('comments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  postId: integer('post_id')
    .notNull()
    .references(() => posts.id),
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
```

Connect to the database, and tell Drizzle Kit where everything is:

::: code-group

<<< ../../examples/blog/src/db/index.ts{ts} [src/db/index.ts]

<<< ../../examples/blog/drizzle.config.ts{ts} [drizzle.config.ts]

:::

Then create the tables:

```bash
npx drizzle-kit push
```

## 3. Write the seed

Say how many rows you want. That is all Thulir needs here:

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

export const thulir = createThulir({ schema });

export const dev = thulir.defineScenario('dev', { seed: 'v1' }, (plan) => {
  plan.addMany(schema.authors, 3);
  plan.addMany(schema.posts, 12);
  plan.addMany(schema.comments, 40);
});

export { db };
```

Preview it. This writes nothing:

```bash
npx thulir run dev --dry-run --show-samples
```

```text
Dry run of "dev" (seed: v1): would write 55 rows. Nothing was changed.
  authors   3 to add
    sample: {"name":"Mr. Jamir Champlin I","email":"mr.jamir.champlin.i@slight-translation.net","bio":"Thymum cubo bos…"}
  posts     12 to add
    sample: {"title":"A simple plan for switching careers","slug":"a-simple-plan-for-switching-careers",…}
```

The email comes from the name, and the slug from the title. Longer text is Latin placeholder text.

Now write it:

```bash
npx thulir run dev --mode reset
```

`reset` clears the tables first, so you can run it as often as you like. You get the same 55 rows every time, and so does anyone else who runs it.

This is what is in your database now:

<DataPreview title="After step 3" :tables="first" />

To browse your own copy, run `npx drizzle-kit studio`.

## 4. Add yourself

Generated authors are good for filling a page. For signing in, linking and demos, you also want one you know. Add this at the end of the scenario:

```ts
const maya = plan.add(schema.authors, { name: 'Maya Rao', email: 'maya@blog.test' });
```

You set the columns you care about, and Thulir fills the others. Run the `reset` command again, and `authors` has a fourth row:

<DataPreview title="After step 4" :tables="withMaya" open="authors" legend="New or changed since step 3" />

Now open the `posts` tab. Posts 3, 5 and 10 belong to Maya, although you only added an author. The seed says "12 posts" without saying who wrote them, so Thulir picks an author for each one, and there is one more to pick from. The other nine posts keep their author, and no post changes its text.

That is fine when you only need posts. The next step is for when it matters who wrote them.

## 5. Decide who wrote what

`plan.addMany` returns the rows it adds, and `plan.pickFrom` chooses among them. Use both so that the 12 posts belong to the three generated authors only. Then give Maya a post of her own. The scenario now contains:

```ts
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
```

Run `reset` again. The 12 posts are back with the authors they had in step 3, and the only new post is Maya's:

<DataPreview title="After step 5" :tables="withPost" open="posts" legend="New or changed since step 3" />

One comment moved to "Hello, world", for the same reason as before: the seed does not say which post a comment belongs to.

## 6. Change the schema

Give posts a reading time. Add this to `posts` in the schema:

```ts
  readingMinutes: integer('reading_minutes').notNull().default(5),
```

Without a rule, every post would take the default of 5 minutes. A factory holds the rules for one table:

<<< ../../examples/blog/src/seed.ts{ts}

Update the tables and seed again:

```bash
npx drizzle-kit push
npx thulir run dev --mode reset
```

Every post now has a reading time between 2 and 12 minutes, and **nothing else changed**: same titles, same authors, same dates. With a single shared `faker.seed()`, one more random call would have changed every value generated after it.

<DataPreview title="After step 6" :tables="withReadingTime" open="posts" legend="New since step 5" />

## Next

- [A shop where the totals add up](./shop.md): values that depend on other rows
- [Plans, Scenarios & Tests](../plans-and-scenarios.md): everything a plan can do
