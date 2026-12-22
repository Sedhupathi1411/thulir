# Thulir, drizzle-seed or Your Own Script?

All three can fill a Drizzle database. This page says when each one fits, including when Thulir does not.

## Short answer

- **You want rows in a simple schema today, or you use MySQL**: use [`drizzle-seed`](https://orm.drizzle.team/docs/seed-overview). It is made by the Drizzle team.
- **You need a handful of fixed rows**, such as roles and one admin user: write a script. You do not need a library.
- **Several people or a staging database share the data, or your schema has many relations and constraints**: use Thulir.

## Differences

|                                           | Your own script  | drizzle-seed               | Thulir                            |
| ----------------------------------------- | ---------------- | -------------------------- | --------------------------------- |
| Same rows for the same seed               | If you take care | Yes                        | Yes                               |
| Describe specific records and their links | Yes              | Rules per table and column | Yes                               |
| Add to a database without overwriting it  | You write it     | Not built in               | `skipExisting`                    |
| Guard against clearing the wrong database | You write it     | Not built in               | Asks for, or requires, the target |
| Reads CHECK constraints                   | You handle them  | No                         | Most of them                      |
| Rows for one test, then rolled back       | You write it     | Not built in               | `withTestPlan`                    |
| MySQL                                     | Yes              | Yes                        | No                                |
| Maturity                                  | —                | Official                   | New                               |

## Measured on real schemas

We asked both tools for 10 rows in every table, with no configuration, on 21 schemas from 20 open-source projects such as Dokploy, Karakeep, Kan and LobeChat.

|                    | Whole schema filled |
| ------------------ | ------------------- |
| Thulir             | 20 of 21            |
| drizzle-seed 0.3.1 | 5 of 21             |

**Read this with care.** We used these same schemas to find and fix problems in Thulir, so its number is better than you should expect on a schema it has never seen. Both tools accept rules for columns they get wrong; this only measures how far you get without any.

**Filled does not mean realistic.** The table counts rows the database accepts. We did not compare how believable the data of the two tools is.

drizzle-seed most often stopped at a column type it does not support, such as `vector` or `tsvector`, or at a unique key or CHECK constraint. Three runs did not finish within 60 seconds. (December 2026, Drizzle ORM 0.45.4, in-memory databases.)
