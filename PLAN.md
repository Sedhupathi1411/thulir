# Launch plan

**Goal:** a developer who finds Thulir through a post can install it without warnings, follow the docs without dead links, and get their database seeded.

**Status:** approved by the owner on 28 December 2026. Only the owner approves changes to it.

**Not now:** custom domain, MySQL support, version 1.0.

## Milestone 1: Safe to share

- [x] **1. Fix the install warning.** `npm install thulir` reports 2 high severity vulnerabilities, both from Faker 9. → [task 001](./tasks/001-upgrade-faker.md)
- [ ] **2. Finish CI.** Add a secret scan, a guard on workflow changes and one overall `test` result, then protect `main`. → [task 002](./tasks/002-finish-ci.md) Left: require pull requests and the `secrets`, `guard` and `test` checks on `main` (owner).
- [x] **3. Release 0.1.0-beta.3.** npm still has beta.2. → [task 003](./tasks/003-release-beta-3.md)
- [x] **4. Redeploy the docs** (owner), right after the release. The README links to tutorials that return 404 on the live site. Steps are in [RELEASING.md](./RELEASING.md#redeploy-the-docs).

## Milestone 2: Good first impression

- [ ] **13. README on the npm page:** make sure the package page shows it. → [task 004](./tasks/004-npm-page-readme.md)
- [x] **14. Logo in the README:** the sprout logo at the top, on GitHub and npm. → [task 005](./tasks/005-readme-logo.md)
- [x] **5. Demo.** About 20 seconds: an empty database fills up, then a second run gives the same rows. Add it to the README and the docs home page.
- [ ] **6. Link preview image** for the docs site and the GitHub repository. The docs site has it; left: deploy the docs and upload `docs/public/social.png` in the GitHub settings (owner).
- [ ] **7. GitHub page** (owner): website link, topics, and a release entry.
- [ ] **8. Feedback and security:** add `SECURITY.md`. Turn on Discussions and private vulnerability reporting (owner).
- [ ] **9. Real testers** (owner): 3 to 5 Drizzle users try it on their own projects. Fix what blocks them.

## Milestone 3: Launch

- [ ] **10. Write one post per place:** Reddit, LinkedIn, the Drizzle Discord, Hacker News, X and Dev.to. Say that it is a beta, who made it and what it cannot do. Check each community's rules on self-promotion.
- [ ] **11. Prepare answers,** first of all to "why not drizzle-seed?". Start from [the comparison](./docs/comparison.md).
- [ ] **12. Post in stages** (owner): the Drizzle community first, fix what they find, then the rest.

## Risks

- Upgrading Faker can change generated values. Do it before people depend on them.
- Thulir is new and tested mostly by us, so unfamiliar schemas may fail. Item 9 is there to find out.

## Open questions

- Should the docs deploy automatically after a merge? They are deployed by hand today and have fallen behind. This would need a Cloudflare token in the GitHub secrets.
