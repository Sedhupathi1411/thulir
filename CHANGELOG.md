# Changelog

Changes that alter the values a seed generates are marked **[data]**.

## 0.1.0-beta.3 (2026-12-23)

- **[data]** Titles fit the table. Posts and articles get titles such as "What I learned from cycling to work", and tasks, todos, issues and tickets get ones such as "Fix the login form for mobile users". Other tables keep the titles they had. Slugs made from these titles change too.

## 0.1.0-beta.2 (2026-12-23)

- Fixed projects failing to load with "does not provide an export named" when a file imports a type without the `type` keyword, such as `import { Client, ClientConfig } from 'pg'`.
- **[data]** Student tables get a realistic `department`, such as "Computer Science", and a `year` of study from 1 to 4. This needs a college or university column beside them, and for `year` a department too.
- Errors in files that Thulir compiles now point at the right line.
- When random links repeat a pair in a join table, the error now suggests `plan.connect`.

## 0.1.0-beta.1 (2026-12-23)

- Fixed the `thulir` command sometimes never exiting after it finished its work, seen with PGlite. The command now runs in a child process, which is ended if it reports its result but does not exit. This adds about 50 ms.

## 0.1.0-beta.0 (2026-12-23)

First beta: scenarios, factories, matchers, datasets, `withTestPlan` and the `thulir` command, for Drizzle ORM on Postgres and SQLite.
