# Thulir (துளிர்)

> Deterministic, git-branch-safe database seeding and test factories for TypeScript ORMs.

**Thulir** (Tamil for _sprout_) lets you define schema-aware factories and deferred relational scenarios once — and reuse them across unit/integration tests, E2E suites, local development, and staging environments.

## Core Principles

- **ORM-first**: Reads schemas directly from your ORM and writes through your ORM client — no raw DB introspection or dialect quirks. (Drizzle ORM first; Prisma next.)
- **Zero magic strings**: Typed `RowRef` / `RowsRef` handles, typed factory traits, and real Drizzle table/column references.
- **Deferred graph planning**: Declare nodes, variable per-parent cardinalities (`{ min: 5, max: 50 }`), and scoped multi-FK pools first, then materialize in topological order with `plan.push()`.
- **Git-branch-safe determinism**: Hierarchical deterministic hashing (`plan.group(...)`) keeps seeds stable across diverging and merging git branches with zero lockfiles.
- **100% open source, local-first, zero telemetry**.

## Repository Structure

```text
packages/
├── core/      # Runtime-agnostic engine (no Node-only APIs, no ORM deps)
├── drizzle/   # Drizzle ORM adapter
├── cli/       # Node.js CLI (`thulir`)
└── thulir/    # Published umbrella npm package (`thulir`, `thulir/drizzle`, `bin: thulir`)
examples/      # Runnable example workspaces
docs/          # Documentation and recipes
```

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

## License

[MIT](./LICENSE)
