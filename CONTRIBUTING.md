# Contributing

Bug reports with a small schema are the most useful contribution. If Thulir fails on your tables, please [open an issue](https://github.com/Sedhupathi1411/thulir/issues/new/choose).

## Set up

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm build      # the examples use the built package
pnpm test
pnpm typecheck
pnpm lint
```

The tests use in-memory databases, so nothing else has to run. `packages/drizzle/tests/live.test.ts` is skipped unless you start real databases with the Docker Compose file next to it.

## Where things are

| Folder             | Contents                                                             |
| ------------------ | -------------------------------------------------------------------- |
| `packages/core`    | Plans, value generation and determinism. Knows nothing about Drizzle |
| `packages/drizzle` | Reads Drizzle schemas and writes rows                                |
| `packages/cli`     | The `thulir` command                                                 |
| `packages/thulir`  | Bundles the three above into the published package                   |

## Before you open a pull request

- Add a test that fails without your change.
- **Do not change existing generated values by accident.** People rely on a seed giving the same rows. If a change has to alter them, say so in the pull request and in `CHANGELOG.md`.
- `packages/core` and `packages/drizzle` must not import Node.js modules, because they also run in Cloudflare Workers.
- For anything large, open an issue first.

Maintainers: see [RELEASING.md](./RELEASING.md) for redeploying the docs and publishing to npm.
