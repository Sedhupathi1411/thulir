# Project guide for agents

Thulir seeds databases for TypeScript developers who use Drizzle ORM on Postgres or SQLite. The same seed always gives the same rows. It is an open-source npm package in beta.

- `PLAN.md`: goal, milestones and priorities. Only the owner approves changes to it.
- `tasks/`: one file per task.
- `CONTRIBUTING.md`: setup and contribution rules. `RELEASING.md`: publishing and deploying.

## Privacy

Free models: any

The code is public. Those models may train on everything they read here. Only the owner changes this line.

## Folders

| Folder             | Contents                                                             |
| ------------------ | -------------------------------------------------------------------- |
| `packages/core`    | Plans, value generation and determinism. Knows nothing about Drizzle |
| `packages/drizzle` | Reads Drizzle schemas and writes rows                                |
| `packages/cli`     | The `thulir` command                                                 |
| `packages/thulir`  | Bundles the three above into the published package                   |
| `examples`         | Runnable apps, also used by the tutorials and tests                  |
| `docs`             | The VitePress docs site                                              |

## Commands

Node.js 22.18 or newer, and pnpm.

- Install: `pnpm install`
- Build: `pnpm build`. Run it before `pnpm typecheck`; the examples use the built package.
- Check: `pnpm lint && pnpm build && pnpm typecheck && pnpm test && pnpm docs:previews --check && pnpm docs:build`
- Fix formatting, Markdown included: `pnpm lint:fix`
- Preview the docs: `pnpm docs:dev`

Tests use in-memory databases. The ones that need real databases are skipped locally and run in CI.

## Rules

- One task, one branch, one PR. Never commit to `main`.
- Never change generated values by accident. If a change has to alter them, mark it **[data]** in `CHANGELOG.md` and say so in the PR.
- `packages/core` and `packages/drizzle` must not import Node.js modules, because they also run in Cloudflare Workers.
- Merging deploys nothing. The owner publishes the npm package and deploys the docs by hand. Don't add a deploy workflow.
- Never commit secrets. Test keys go in `.dev.vars`, which git ignores.
- Changes under `.github/` need the owner's approval, given with the `owner-approved` label.
