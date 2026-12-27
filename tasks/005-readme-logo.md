# 005: Add the Thulir logo to the README

**Level:** UI
**Milestone:** 2
**Issue:**

## Goal

The sprout logo shows at the top of the README on GitHub and on the npm package page.

## Files to change

- `README.md`: add `docs/public/logo.svg` above the title, small and centred
- `scripts/npm-readme.mjs`: only if the image link does not become an absolute one when packing

## Details

Use the existing logo, not an emoji. Check it in GitHub's light and dark themes, and on a phone.

## Don't change

- The logo itself, or the README wording

## Edge cases

- npm cannot load a relative image path, so the packed README needs a full address.
- The npm page only changes after the next version is published.

## Tests that must pass

- Command: `pnpm lint && pnpm build && pnpm test`
- New tests to write: one if the packing script changes
