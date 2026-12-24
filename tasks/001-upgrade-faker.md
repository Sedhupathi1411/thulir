# 001: Upgrade Faker to a version without the security warning

**Level:** senior
**Milestone:** 1

## Goal

Installing Thulir reports no vulnerabilities. Faker up to 10.4.0 is affected by [GHSA-qxc2-j82w-r537](https://github.com/advisories/GHSA-qxc2-j82w-r537) (`helpers.fake`). Thulir does not call that function directly, but every user sees the warning.

## Files to change

- `packages/core/package.json`, `packages/thulir/package.json`: `@faker-js/faker` to exactly `10.6.0`, without `^`. A range would let two installs give different rows for the same seed: 10.5.0 and 10.6.0 generate different names, emails and phone numbers
- `pnpm-lock.yaml`: through `pnpm install`
- `packages/core/src`: only what the new major version requires
- `docs/tutorials/previews/`: through `pnpm docs:previews`, if values change
- `CHANGELOG.md`: under 0.1.0-beta.3, which is not published yet

## Details

- Read Faker's v10 upgrade guide first.
- Compare the rows generated before and after for the example apps. If any differ, mark the changelog entry **[data]** and list what changed in the PR.

## Don't change

- The public API, or the minimum Node.js version (22.18)
- Tests, only to make them pass. Explain any expected value that has to change.

## Edge cases

- Faker 10 is published as ES modules only. Projects using CommonJS must still load; `packages/cli/src/first-run.test.ts` covers this.
- `packages/core` must still run in Cloudflare Workers.

## Tests that must pass

- `pnpm lint && pnpm build && pnpm typecheck && pnpm test && pnpm docs:previews --check && pnpm docs:build`
- By hand: `pnpm pack` in `packages/thulir`, install the file in an empty npm project, and `npm audit` reports nothing for `thulir` or `@faker-js/faker`.
