---

layout: home

hero:
name: Thulir (துளிர்)
text: Deterministic, git-safe database seeding
tagline: One relational data story for local dev, staging sync, and isolated Drizzle tests — zero lockfiles, zero Node APIs in core.
actions: - theme: brand
text: Get Started
link: /getting-started - theme: alt
text: Data Engine
link: /data-engine - theme: alt
text: View on GitHub
link: https://github.com/Sedhupathi1411/thulir

features:

- title: Git-Branch-Safe Determinism
  details: Pure-JS 64-bit FNV-1a + SplitMix64 per-cell seed derivation keeps local == staging parity across diverging branches and merges without lockfiles.
- title: Zero-Factory Day 1
  details: Pass raw Drizzle tables directly. Built-in coherent heuristics align names, emails, slugs, temporal ranges, and lifecycle timestamps out of the box.
- title: Lazy Cell DAG
  details: Resolve 1:1 peers regardless of FK direction, multi-hop related() traversals, children() aggregates, async Suspense replay, and exact CellCycleError traces.
- title: Dataset-Free Correlated Data
  details: Bind static arrays, JSON imports, async loaders, or library pickers directly to Drizzle columns with automatic static-override filtering.
- title: Stateless Staging Sync
  details: Run mode 'skipExisting' to hydrate pre-existing rows via matchBy, unique keys, or PKs so child tables link cleanly without overwriting human edits.
- title: Edge & Serverless Native
  details: Zero Node built-ins in core. Built for Node, Bun, Deno, Cloudflare D1 (100-param chunking), Durable Object SQLite, Hyperdrive, and Neon Serverless.

---
