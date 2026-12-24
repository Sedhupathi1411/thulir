# Releasing

For maintainers: how to redeploy the docs site and publish Thulir to npm. Run everything from the repository root unless a step says otherwise.

| What      | Where                                                                    |
| --------- | ------------------------------------------------------------------------ |
| Docs site | <https://thulir-docs.pages.dev> (Cloudflare Pages project `thulir-docs`) |
| Package   | <https://www.npmjs.com/package/thulir>                                   |
| Code      | <https://github.com/Sedhupathi1411/thulir>, branch `main`                |

## Redeploy the docs

Pushing to GitHub does **not** update the site. Redeploy after every change in `docs/`.

**1. Log in** (first time on a machine). Pick the Cloudflare account that owns `thulir-docs`.

```bash
npx wrangler login
npx wrangler pages project list   # must show thulir-docs
```

**2. Preview your changes**

```bash
pnpm install
pnpm docs:dev
```

**3. Build and deploy**

```bash
pnpm docs:build   # also fails on dead links
npx wrangler pages deploy docs/.vitepress/dist --project-name thulir-docs --branch main
```

Keep `--branch main`: it is the production branch. Any other name creates a preview at `<branch>.thulir-docs.pages.dev` and leaves the real site as it was.

**4. Check it**

```bash
curl -sI https://thulir-docs.pages.dev/getting-started | head -1
curl -s https://thulir-docs.pages.dev/llms-full.txt | head -5
```

The first command should print `200`. A page can fail with a `522` for a moment after the first deployment.

### Undo a bad deployment

In the Cloudflare dashboard, open **Workers & Pages → thulir-docs → Deployments**, find the last good one and choose **Rollback**. Or check out the last good commit and repeat step 3.

### Move to another address

Update all three places, then redeploy. The npm page only changes with the next published version.

- `homepage` in `packages/thulir/package.json`
- `domain` in `docs/.vitepress/config.ts`
- the "Set Up with AI" prompt in `docs/getting-started.md`

To use your own domain, add it under **thulir-docs → Custom domains**. The `pages.dev` address keeps working.

## Publish to npm

A published version number can never be used again, even after unpublishing.

**1. Set the version** in both places. A test fails if they differ.

- `version` in `packages/thulir/package.json`
- `CLI_VERSION` in `packages/cli/src/index.ts`

**2. Update `CHANGELOG.md`.** Mark changes to generated values with **[data]**.

**3. Check everything**

```bash
pnpm install
pnpm lint && pnpm build && pnpm typecheck && pnpm test && pnpm docs:build
```

**4. Open a pull request, wait for CI to pass, and merge it.** `main` only changes through pull requests.

```bash
git switch -c release/0.1.0-beta.1
git commit -am "Release 0.1.0-beta.1"
git push -u origin release/0.1.0-beta.1
gh pr create --fill
gh pr checks --watch
gh pr merge --squash --delete-branch
git switch main
git pull
```

Publish and tag from this updated `main`.

**5. Try the package in a clean project**

```bash
cd packages/thulir
pnpm pack --pack-destination /tmp      # builds first
```

In a new folder, run `npm init -y`, install the `.tgz` file and follow the README.

**6. Publish**, still in `packages/thulir`:

```bash
npm login
npm whoami
pnpm publish --tag beta --dry-run      # shows the version and files, publishes nothing
pnpm publish --tag beta
```

Use `--tag beta` for versions such as `0.1.0-beta.1`. Leave it out for a stable release.

Until there is a stable release, also point `latest` at the new beta. Otherwise a plain `npm install thulir` keeps giving people the older one:

```bash
npm dist-tag add thulir@0.1.0-beta.1 latest
```

**7. Check what users get**

```bash
npm dist-tag ls thulir
npm view thulir@beta version
```

A new version can take a few minutes to appear. The very first release showed a placeholder called `0.0.0-stage` until then.

**8. Tag the release**

```bash
git tag v0.1.0-beta.0
git push origin v0.1.0-beta.0
gh release create v0.1.0-beta.0 --prerelease --notes-file CHANGELOG.md
```

**9. Redeploy the docs** if they changed.

### If a published version is broken

Publish a fixed version, then warn people off the old one:

```bash
npm deprecate thulir@0.1.0-beta.0 "Broken, use 0.1.0-beta.1"
```
