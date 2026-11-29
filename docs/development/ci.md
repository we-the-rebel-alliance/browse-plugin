# CI

Every job runs on the organisation's public self-hosted runner, `boxd-public`. Actions are pinned by commit.

## The `ci` workflow

`.github/workflows/ci.yml` runs on a pull request, on a push to `master` and by hand. Its `docs` job builds the MkDocs
site with `mkdocs build --strict`. The required `ci` job needs `docs`, so a site that does not build fails the one check
the default branch requires.

The `ci` job then:

1. Checks out the repository without credentials.
2. Installs Node 24 and Bun 1.4.4, the Bun inside stock OpenCode 2.4.1.
3. Fetches the contract over HTTPS.
4. Runs `npm ci --ignore-scripts`.
5. Fails when the committed `dist/` is not the bundle the sources make.
6. Restores the MCP wrapper's executable bit.
7. Runs `npm run check`.

The step order keeps a stale bundle and a broken docs site ahead of the slower suites.

## The `docs` workflow

`.github/workflows/docs.yml` publishes the site to GitHub Pages only on a push to `master`. It builds with the same
pinned `docs/requirements.txt`, configures Pages, uploads the site and deploys it. A manual run builds the site and
stops.

## The `release` workflow

`.github/workflows/release.yml` runs on a `v*` tag. Its `check` job re-runs `npm run check` on the tag, its `native` job
builds and verifies the four platform files, and only `publish` holds a contents write token. See
[release](release.md).

## Locally

Run the same checks before a pull request:

```sh
npm ci --ignore-scripts
npm run check
```

For the site, install `docs/requirements.txt` in a virtual environment and run `mkdocs build --strict`.
