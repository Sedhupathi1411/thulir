# Changelog

Changes that alter the values a seed generates are marked **[data]**.

## 0.1.0-beta.1 (2026-12-23)

- Fixed the `thulir` command sometimes never exiting after it finished its work, seen with PGlite. The command now runs in a child process, which is ended if it reports its result but does not exit. This adds about 50 ms.

## 0.1.0-beta.0 (2026-12-23)

First beta: scenarios, factories, matchers, datasets, `withTestPlan` and the `thulir` command, for Drizzle ORM on Postgres and SQLite.
