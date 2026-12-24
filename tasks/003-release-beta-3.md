# 003: Release 0.1.0-beta.3

**Level:** senior prepares, owner publishes
**Milestone:** 1
**Needs:** 001

## Goal

`npm install thulir` gives people beta.3, without security warnings.

## Files to change

- `CHANGELOG.md`: set the beta.3 date to the release day

The version is already set to `0.1.0-beta.3`.

## Details

Follow "Publish to npm" in [RELEASING.md](../RELEASING.md).

1. Agent: steps 3 to 5, the checks and a trial install in an empty project.
2. Owner: step 6, publishing. Also point `latest` at beta.3.
3. Agent: step 7, then follow the README quickstart with the published package.
4. Owner: step 8, the tag and GitHub release, then redeploy the docs.

## Edge cases

- A published version number can never be used again. Do not publish until every check passes.

## Tests that must pass

- `npm dist-tag ls thulir` shows beta.3 for both `beta` and `latest`.
- Seeding twice with `--mode reset` gives the same rows.
- <https://thulir-docs.pages.dev/tutorials/> and `/tutorials/blog` open.
