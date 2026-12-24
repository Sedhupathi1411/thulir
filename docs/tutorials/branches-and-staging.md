<script setup>
import start from './previews/branches-1.json';
import merged from './previews/branches-2.json';
import staging from './previews/branches-3.json';
</script>

# Two Branches, One Staging Database

You add a column on your branch. A teammate adds a table on theirs. Both get merged, and staging must get both without losing what the testers did there. In this tutorial you play all the parts.

It takes about fifteen minutes. The finished code, after both merges, is in [`examples/task-tracker`](https://github.com/Sedhupathi1411/thulir/tree/main/examples/task-tracker).

## 1. Create the project

```bash
mkdir task-tracker && cd task-tracker
npm init -y && npm pkg set type=module
npm install drizzle-orm @libsql/client
npm install -D drizzle-kit thulir@beta
```

Two SQLite files stand in for your laptop and for staging: `local.db`, and `staging.db` when you set `DATABASE_URL`.

::: code-group

<<< ../../examples/task-tracker/src/db/index.ts{ts} [src/db/index.ts]

<<< ../../examples/task-tracker/drizzle.config.ts{ts} [drizzle.config.ts]

:::

```ts
// src/db/schema.ts
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
});

export const tasks = sqliteTable('tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  status: text('status', { enum: ['todo', 'doing', 'done'] })
    .notNull()
    .default('todo'),
  assigneeId: integer('assignee_id')
    .notNull()
    .references(() => users.id),
});
```

```ts
// src/seed.ts
import { createThulir, defineFactory } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

const taskFactory = defineFactory(schema.tasks, {
  matchBy: schema.tasks.title,
});

export const thulir = createThulir({ schema, factories: [taskFactory] });

export const app = thulir.defineScenario('app', { seed: 'v1' }, (plan) => {
  plan.addMany(schema.users, 5);
  plan.addMany(taskFactory, 12);
});

export { db };
```

`matchBy` tells Thulir how to recognise a task that is already in the database. Users do not need it, because their email is unique.

## 2. Seed both databases

Commit the project, then fill your local database and staging:

```bash
printf 'node_modules\n*.db\n' > .gitignore
git init -b main && git add -A && git commit -m "Task tracker"

npx drizzle-kit push
npx thulir run app --mode reset

DATABASE_URL=file:staging.db npx drizzle-kit push
DATABASE_URL=file:staging.db npx thulir run app --mode skipExisting
```

Both now hold the same rows:

<DataPreview title="Local and staging" :tables="start" open="tasks" />

Task 1 is "Redesign the billing page for small screens", assigned to America Considine, in both places. When a tester says "task 1 looks wrong", you can open the same task on your machine.

## 3. A tester changes staging

A tester marks task 1 as done and renames user 2 to "Priya Nair". Play the tester with `DATABASE_URL=file:staging.db npx drizzle-kit studio`.

## 4. Your branch: add a column

```bash
git switch -c priorities
```

Add a priority to `tasks`, below `status`:

```ts
  priority: text('priority', { enum: ['low', 'normal', 'high'] })
    .notNull()
    .default('normal'),
```

```bash
npx drizzle-kit push
npx thulir run app --mode reset
git commit -am "Add task priority"
```

Your tasks now have a mix of priorities. Their ids, titles, statuses and assignees are what they were before.

## 5. Your teammate's branch: add a table

```bash
git switch main && git switch -c comments
```

Add this at the end of the schema:

```ts
export const comments = sqliteTable('comments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  taskId: integer('task_id')
    .notNull()
    .references(() => tasks.id),
  authorId: integer('author_id')
    .notNull()
    .references(() => users.id),
  body: text('body').notNull(),
});
```

And change the seed to:

<<< ../../examples/task-tracker/src/seed.ts{ts}

```bash
git commit -am "Add comments"
```

## 6. Merge both

```bash
git switch main
git merge priorities --no-edit
git merge comments --no-edit

npx drizzle-kit push
npx thulir run app --mode reset
```

The 12 tasks are the same as on `main`, now with the priorities from one branch and the comments from the other. Neither branch had to know about the other.

<DataPreview title="Local, after both merges" :tables="merged" open="tasks" legend="New since step 2" />

Git can still report a conflict when two branches edit the same lines of the seed file. You resolve it like any other: keep both.

## 7. Update staging

```bash
DATABASE_URL=file:staging.db npx drizzle-kit push
DATABASE_URL=file:staging.db npx thulir run app --mode skipExisting
```

```text
Seeded "app" (seed: v1): 20 rows written.
  users     5 already there
  tasks     12 already there
  comments  20 added
```

Task 1 is still done, and user 2 is still called Priya Nair. Only the comments are new. Run the last command again and it writes 0 rows.

<DataPreview title="Staging, after the update" :tables="staging" open="tasks" legend="Different from your local database" />

## What does not carry over

- **New columns on old rows.** Staging's 12 tasks all have the priority `normal`, the column default, while your local ones vary. `skipExisting` never updates a row that exists. If staging needs real values, set them in the migration that adds the column.
- **Edits made on staging.** They stay on staging. Your local task 1 is not done.
- **The value used to recognise a row.** If someone changes a task's title, Thulir no longer finds that task and adds the original again. Choose a column for `matchBy` that people rarely edit.
- **Links you left to Thulir, when you add parents.** With a sixth user, a few tasks would move to that user in a fresh database. Set `assigneeId` yourself where that matters.

## Next

On a real project, staging is a remote database and the last step runs in CI. [Shared Staging Databases](../staging.md) covers both, and how to make sure `reset` can never clear the wrong one.
