# Examples

**Start here.** Each of these has a [tutorial](https://thulir-docs.pages.dev/tutorials/) that builds it from an empty folder:

| Example                          | Shows                                                          |
| -------------------------------- | -------------------------------------------------------------- |
| [`blog`](./blog)                 | The smallest useful seed, on SQLite                            |
| [`shop`](./shop)                 | Prices and totals that agree, and a test, on Postgres (PGlite) |
| [`task-tracker`](./task-tracker) | Merging seed changes and updating staging, on SQLite           |

To run one, do this once in the repository root:

```bash
pnpm install && pnpm build && pnpm install   # the second install links the thulir command
```

Then, for example in `examples/blog`:

```bash
pnpm exec drizzle-kit push
pnpm exec thulir run dev --mode reset   # the scenario in task-tracker is called "app"
```

**With a web framework or on Cloudflare:**

| Example                                                              | Shows                                        |
| -------------------------------------------------------------------- | -------------------------------------------- |
| [`hono-drizzle`](./hono-drizzle)                                     | Hono API with factories, a dataset and tests |
| [`cloudflare-d1`](./cloudflare-d1)                                   | Cloudflare D1                                |
| [`cloudflare-d1-do`](./cloudflare-d1-do)                             | D1 with Durable Objects                      |
| [`cloudflare-postgres-hyperdrive`](./cloudflare-postgres-hyperdrive) | Postgres through Hyperdrive                  |
| [`cloudflare-postgres-neon`](./cloudflare-postgres-neon)             | Neon                                         |
