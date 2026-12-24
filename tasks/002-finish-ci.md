# 002: Finish CI and protect `main`

**Level:** senior
**Milestone:** 1

## Goal

Every pull request is tested and scanned for secrets, and `main` only changes through pull requests that pass.

## Files to change

- `.github/workflows/ci.yml`: add the three jobs below
- `RELEASING.md`: step 4 of publishing says to push to `main`; describe a pull request instead

## Details

- `secrets`: scan the git history with gitleaks.
- `guard`: fail if a pull request changes `.github/` without the `owner-approved` label. CI must run again when a label is added or removed.
- `test`: a final job that needs `check`, `drizzle`, `secrets` and the existing test matrix, and fails unless all of them succeeded. Use `if: always()`, because a skipped required check counts as passed. The matrix job already has the id `test`, so rename that id, not its display name.
- After merging, require `secrets`, `guard` and `test` on `main`.

## Don't change

- What the existing jobs run
- Do not add a deploy workflow. The npm package and the docs are published by hand.

## Edge cases

- `pnpm build` must run before `pnpm typecheck`; the examples use the built package.
- Pull requests from forks have a read-only token and no secrets.

## Tests that must pass

- All jobs pass on the pull request. `guard` fails before the owner adds the label and passes after.

The owner must approve this task's pull request and the protection of `main`.
