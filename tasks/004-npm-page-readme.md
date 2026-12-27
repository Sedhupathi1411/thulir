# 004: Show the README on the npm package page

**Level:** junior
**Milestone:** 2
**Issue:**

## Goal

<https://www.npmjs.com/package/thulir> shows the README, with links that work from there.

## Files to change

- `scripts/npm-readme.mjs`, `packages/thulir/package.json`: only if the check below finds a fault

## Details

Checked on 28 December 2026: the published 0.1.0-beta.3 package contains `README.md`, and the npm registry returns README text for `thulir`. First open the npm page in a browser. If the README still does not show, find out why before changing anything.

## Don't change

- The root `README.md` wording. `packages/thulir/README.md` is written from it when packing, so do not edit or commit that file.

## Edge cases

- A change to the package page only appears after the next version is published.

## Tests that must pass

- Command: `pnpm lint && pnpm build && pnpm test`
- New tests to write: one for any fault fixed in the packing script
